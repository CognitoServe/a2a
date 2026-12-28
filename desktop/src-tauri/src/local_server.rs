//! Starts the A2A server when it runs on this computer in Docker (D-086): Docker Desktop first, then the server's two
//! containers. Only the server this computer reports to is started, found by the port of its address; nothing is
//! created, changed or stopped, and no other container is touched. A server elsewhere is never contacted from here.

use std::io::Read;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::NO_WINDOW;

/// What the window shows: "" (nothing to say), "docker" and "server" (starting), or why it did not work.
pub type Step = &'static str;

const DOCKER_WAIT: Duration = Duration::from_secs(240);
/// Docker reports no status while it begins to start.
const DOCKER_GRACE: Duration = Duration::from_secs(45);
const SERVER_WAIT: Duration = Duration::from_secs(120);

/// One start at a time; whoever comes second waits and then finds it running.
static STARTING: Mutex<()> = Mutex::new(());

/// The port of a server address on this computer; `None` for a server elsewhere.
pub fn local_port(address: &str) -> Option<u16> {
    let url: tauri::Url = address.parse().ok()?;
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")).then(|| url.port_or_known_default()).flatten()
}

fn answers(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(2)).is_ok()
}

fn docker_folder() -> Option<PathBuf> {
    // The installed program only: never a `docker` found on the PATH.
    let folder = Path::new(&std::env::var_os("ProgramFiles")?).join("Docker").join("Docker");
    folder.join("resources").join("bin").join("docker.exe").is_file().then_some(folder)
}

/// The output of a fixed `docker` command; `None` if it fails or takes longer than `seconds`.
fn docker(folder: &Path, seconds: u64, args: &[&str]) -> Option<String> {
    let mut child = Command::new(folder.join("resources").join("bin").join("docker.exe"))
        .args(args)
        .creation_flags(NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut output = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = output.read_to_string(&mut text);
        text
    });
    let end = Instant::now() + Duration::from_secs(seconds);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return if status.success() { reader.join().ok() } else { None },
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn wait_until(limit: Duration, mut test: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + limit;
    loop {
        if test() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

/// Some programs start others with a private copy of `%LOCALAPPDATA%` (the Claude desktop app does). Docker Desktop cannot
/// start there: it finds a dead socket file it can neither use nor delete, and shows an error (EXP-4.67).
fn private_view() -> bool {
    let Some(folder) = std::env::var_os("LOCALAPPDATA") else { return false };
    let probe = Path::new(&folder).join(format!("a2a-{}.tmp", std::process::id()));
    if std::fs::write(&probe, "").is_err() {
        return false;
    }
    let real = std::fs::canonicalize(&probe);
    let _ = std::fs::remove_file(&probe);
    real.is_ok_and(|path| is_private(&path.to_string_lossy()))
}

fn is_private(path: &str) -> bool {
    path.to_ascii_lowercase().contains("\\localcache\\")
}

/// Starts Docker Desktop. `plainly`: by Windows Explorer, as from the Start menu, so outside any private copy.
fn start_docker(folder: &Path, plainly: bool) -> bool {
    let program = folder.join("Docker Desktop.exe");
    if plainly {
        let Some(windows) = std::env::var_os("SystemRoot") else { return false };
        return Command::new(Path::new(&windows).join("explorer.exe")).arg(program).spawn().is_ok();
    }
    // Docker's own command starts it in the background; older versions do not have it.
    docker(folder, 60, &["desktop", "start", "--detach"]).is_some() || Command::new(program).spawn().is_ok()
}

fn engine_runs(folder: &Path) -> bool {
    docker(folder, 10, &["version", "--format", "{{.Server.Version}}"]).is_some_and(|v| !v.trim().is_empty())
}

const DESCRIBE: &str = r#"{{.Id}}|{{.Config.Image}}|{{index .Config.Labels "com.docker.compose.project"}}|{{json .HostConfig.PortBindings}}"#;

/// The A2A server container published on `port`, and its Compose project, from lines in the form of `DESCRIBE`.
fn pick(lines: &str, port: u16) -> Option<(String, String)> {
    let wanted = port.to_string();
    lines.lines().find_map(|line| {
        let mut parts = line.splitn(4, '|');
        let (id, image, project, ports) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
        let ports: serde_json::Value = serde_json::from_str(ports).ok()?;
        let published = ports.as_object()?.values().filter_map(|b| b.as_array()).flatten().any(|b| b["HostPort"].as_str() == Some(wanted.as_str()));
        (published && image.split(':').next() == Some("a2a-server") && !project.is_empty()).then(|| (id.to_string(), project.to_string()))
    })
}

fn containers(folder: &Path, filters: &[&str]) -> Vec<String> {
    let mut args = vec!["ps", "-aq", "--no-trunc"];
    for filter in filters {
        args.extend(["--filter", filter]);
    }
    docker(folder, 20, &args).map(|text| text.split_whitespace().map(str::to_string).collect()).unwrap_or_default()
}

fn find(folder: &Path, port: u16) -> Option<(String, String)> {
    let ids = containers(folder, &["label=com.docker.compose.service=server"]);
    if ids.is_empty() {
        return None;
    }
    let mut args = vec!["inspect", "--format", DESCRIBE];
    args.extend(ids.iter().map(String::as_str));
    pick(&docker(folder, 20, &args)?, port)
}

/// Makes sure the server on `port` of this computer runs, and waits until it is ready. `say` hears each step.
pub fn start(port: u16, say: impl Fn(Step)) -> Result<(), Step> {
    let _one = STARTING.lock().unwrap_or_else(|e| e.into_inner());
    let folder = docker_folder();
    // Docker opens the port a little before the server behind it is ready.
    let half_started = |f: &PathBuf| !containers(f, &["label=com.docker.compose.service=server", &format!("publish={port}"), "health=starting"]).is_empty();
    if answers(port) && !folder.as_ref().is_some_and(half_started) {
        return Ok(());
    }
    let folder = folder.ok_or("docker_missing")?;
    if !engine_runs(&folder) {
        say("docker");
        if !start_docker(&folder, private_view()) {
            return Err("docker_failed");
        }
        // Docker can end with an error while it starts; a second start, as a plain Windows program, gets past that.
        let (since, mut again) = (Instant::now(), false);
        let runs = wait_until(DOCKER_WAIT, || {
            if engine_runs(&folder) {
                return true;
            }
            if !again && since.elapsed() > DOCKER_GRACE && docker(&folder, 10, &["desktop", "status"]).is_none() {
                again = true;
                start_docker(&folder, true);
            }
            false
        });
        if !runs {
            return Err("docker_failed");
        }
    }
    say("server");
    let (server, project) = find(&folder, port).ok_or("not_here")?;
    let database = containers(&folder, &[&format!("label=com.docker.compose.project={project}"), "label=com.docker.compose.service=db"]);
    // Starting one that already runs changes nothing. The server waits for its database by itself.
    let mut args = vec!["start"];
    args.extend(database.iter().map(String::as_str));
    args.push(&server);
    docker(&folder, 60, &args).ok_or("server_failed")?;
    // "running healthy" once ready. A container that ended (or was stopped meanwhile) is not waited for.
    let state = || docker(&folder, 10, &["inspect", "--format", "{{.State.Status}} {{.State.Health.Status}}", &server]).unwrap_or_default();
    let mut now = String::new();
    wait_until(SERVER_WAIT, || {
        now = state().trim().to_string();
        now.starts_with("exited") || (now == "running healthy" && answers(port))
    });
    if now == "running healthy" { Ok(()) } else { Err("server_failed") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_server_on_this_computer_is_started() {
        assert_eq!(local_port("https://localhost:8443"), Some(8443));
        assert_eq!(local_port("https://127.0.0.1"), Some(443));
        assert_eq!(local_port("https://[::1]:9000"), Some(9000));
        for elsewhere in ["https://a2a.example.com:8443", "https://localhost.example.com", "https://192.168.1.4:8443", "nonsense", ""] {
            assert_eq!(local_port(elsewhere), None, "{elsewhere}");
        }
    }

    #[test]
    fn a_private_copy_of_the_data_folder_is_recognised() {
        assert!(is_private(r"\\?\C:\Users\x\AppData\Local\Packages\App_1\LocalCache\Local\a2a-1.tmp"));
        assert!(!is_private(r"\\?\C:\Users\x\AppData\Local\a2a-1.tmp"));
    }

    #[test]
    fn only_the_a2a_server_with_the_right_port_is_chosen() {
        let lines = concat!(
            "aaa|other-app|shop|{\"8443/tcp\":[{\"HostIp\":\"\",\"HostPort\":\"8443\"}]}\n",
            "bbb|a2a-server|a2a-check|{\"8443/tcp\":[{\"HostIp\":\"127.0.0.1\",\"HostPort\":\"9443\"}]}\n",
            "ccc|a2a-server|a2a|{\"8443/tcp\":[{\"HostIp\":\"127.0.0.1\",\"HostPort\":\"8443\"}]}\n",
            "ddd|a2a-server|hosted|{}\n",
        );
        assert_eq!(pick(lines, 8443), Some(("ccc".into(), "a2a".into())));
        assert_eq!(pick(lines, 9443), Some(("bbb".into(), "a2a-check".into())));
        assert_eq!(pick(lines, 443), None);
        assert_eq!(pick("ccc|a2a-server|a2a|null\nrubbish", 8443), None);
    }
}
