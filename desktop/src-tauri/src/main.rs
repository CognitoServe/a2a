//! A2A desktop client (D-067, D-094): a tray icon, one window and the bundled reporter.
//!
//! The reporter is the same Node.js program as before, shipped with its own `node.exe` under `runtime\`. This shell never
//! reads conversation content: it runs fixed `a2a.js` commands (status, start, stop, local-only, link, unlink, connect, personal)
//! and shows the dashboard that the reporter serves on this computer. Closing the window does not stop monitoring; the
//! tray stays until "Exit A2A", which also stops the reporter. A team server on this computer is started with monitoring
//! (`local_server.rs`), and never stopped from here.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod local_server;

use std::io::{BufRead, BufReader};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_opener::OpenerExt;

/// CREATE_NO_WINDOW: the CLI runs without a console window flashing up.
const NO_WINDOW: u32 = 0x0800_0000;
const HIDDEN_ARG: &str = "--hidden";

/// The installed app's identity (`tauri.conf.json`); a test build has another one (`tauri.test.conf.json`).
const REAL_IDENTIFIER: &str = "app.a2a.desktop";
/// Folders of its own that a test build needs, so that it never reaches the person's history or agent settings.
const OWN_FOLDERS: [&str; 4] = ["A2A_DESKTOP_ROOT", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "A2A_ANTIGRAVITY_DIR"];

/// Whether this build may run here: the installed app always, a test build only with all its own folders, as its installer
/// asks too (D-092). Windows starts programs at sign-in without them.
fn may_run(identifier: &str, variable: impl Fn(&str) -> Option<String>) -> bool {
    if identifier == REAL_IDENTIFIER {
        return true;
    }
    let real = variable("USERPROFILE").map(|home| Path::new(&home).join(".a2a").to_string_lossy().to_lowercase());
    let root = variable("A2A_DESKTOP_ROOT").map(|r| r.replace('/', "\\").trim_end_matches('\\').to_lowercase());
    root != real && OWN_FOLDERS.iter().all(|name| variable(name).is_some_and(|value| Path::new(&value).is_absolute()))
}

struct Runtime {
    node: PathBuf,
    cli: PathBuf,
    /// The data folder; `None` = the reporter's default, `%USERPROFILE%\.a2a`. `A2A_DESKTOP_ROOT` (absolute) is for
    /// isolated tests and advanced users.
    root: Option<String>,
}

/// Paths from Tauri can carry the `\\?\` prefix; hook commands and Node.js want plain drive paths.
fn plain(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy().to_string();
    PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text))
}

fn runtime(app: &AppHandle) -> Result<Runtime, String> {
    let base = plain(app.path().resource_dir().map_err(|_| "resource folder not found".to_string())?).join("runtime");
    let root = std::env::var("A2A_DESKTOP_ROOT").ok().filter(|r| Path::new(r).is_absolute());
    Ok(Runtime { node: base.join("node").join("node.exe"), cli: base.join("reporter").join("dist").join("src").join("a2a.js"), root })
}

/// Runs `a2a.js <args> [--root <root>]` with the bundled Node.js; returns its exit code and its text.
fn cli(rt: &Runtime, args: &[&str]) -> Result<(i32, String), String> {
    let mut command = Command::new(&rt.node);
    command.arg(&rt.cli).args(args);
    if let Some(root) = &rt.root {
        command.arg("--root").arg(root);
    }
    command.env_remove("A2A_DEV_TOKEN").creation_flags(NO_WINDOW);
    let out = command.output().map_err(|_| "the bundled reporter could not be run; reinstall A2A".to_string())?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok((out.status.code().unwrap_or(1), text.trim_end().to_string()))
}

fn data_folder(rt: &Runtime) -> Option<PathBuf> {
    rt.root.clone().map(PathBuf::from).or_else(|| std::env::var("USERPROFILE").ok().map(|home| Path::new(&home).join(".a2a")))
}

/// The reporter's pipe exists: the same name rule as `ipc.ts` (sha256 of the lower-case absolute data folder). Listing
/// `\\.\pipe\` never connects to the reporter.
fn reporter_running(rt: &Runtime) -> bool {
    let Some(root) = data_folder(rt) else { return false };
    let mut hash = Sha256::new();
    hash.update(format!("a2a:pipe:v1\0{}", root.to_string_lossy().to_lowercase()).as_bytes());
    let name = format!("a2a-reporter-{}", &hex(&hash.finalize())[..32]);
    std::fs::read_dir(r"\\.\pipe\").map(|entries| entries.flatten().any(|e| e.file_name().to_string_lossy().eq_ignore_ascii_case(&name))).unwrap_or(false)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Set up: enrolled with a server, or local-only use chosen (both files live in the reporter folder).
fn configured(rt: &Runtime) -> bool {
    data_folder(rt).map(|root| {
        let dir = root.join("reporter");
        dir.join("local-only.json").exists() || std::fs::read_dir(&dir).map(|e| e.flatten().any(|f| f.file_name().to_string_lossy().starts_with("credential"))).unwrap_or(false)
    }).unwrap_or(false)
}

/// `a2a.js stop` leaves this mark until the next start: the person turned monitoring off, so nothing starts it again.
fn stopped_on_purpose(rt: &Runtime) -> bool {
    data_folder(rt).is_some_and(|root| root.join("reporter").join("stopped").exists())
}

/// How long to wait before starting a reporter that ended by itself again: soon at first, then every five minutes.
fn restart_wait(tries: u32) -> Duration {
    Duration::from_secs(match tries {
        0 => 0,
        1 => 30,
        2 => 60,
        _ => 300,
    })
}

/// What the reporter last wrote for the tray (`live.ts`): counts, and at most six sessions by agent and project label.
#[derive(Default, PartialEq, serde::Deserialize)]
struct Live {
    counts: std::collections::BTreeMap<String, u32>,
    sessions: Vec<LiveSession>,
}
#[derive(PartialEq, serde::Deserialize)]
struct LiveSession {
    provider: String,
    project: Option<String>,
    state: String,
}

fn live(rt: &Runtime) -> Live {
    data_folder(rt)
        .map(|root| root.join("reporter").join("live.json"))
        .filter(|file| std::fs::metadata(file).is_ok_and(|m| m.len() < 64 * 1024))
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

const STATES: [(&str, &str); 4] = [("needs_approval", "needs approval"), ("failed", "failed"), ("working", "working"), ("your_turn", "waiting for you")];

/// "1 needs approval, 2 working"; nothing without sessions.
fn live_summary(live: &Live) -> Option<String> {
    let parts: Vec<String> = STATES.iter().filter_map(|(key, text)| live.counts.get(*key).filter(|n| **n > 0).map(|n| format!("{n} {text}"))).collect();
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// One menu line. `&` marks a shortcut letter in Windows menus, so one in a label is doubled.
fn live_line(session: &LiveSession) -> String {
    let agent = match session.provider.as_str() {
        "claude-code" => "Claude Code",
        "codex" => "Codex",
        "antigravity" => "Antigravity",
        _ => "Agent",
    };
    let state = STATES.iter().find(|(key, _)| *key == session.state).map_or("active", |(_, text)| text);
    let project = session.project.as_deref().map(|p| format!(" · {}", p.chars().take(40).collect::<String>().replace('&', "&&"))).unwrap_or_default();
    format!("{agent}{project}: {state}")
}

/// The tray menu for the current state. A session line opens the dashboard; nothing here acts on an agent.
fn tray_menu(app: &AppHandle, running: bool, live: &Live) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str, enabled: bool| MenuItem::with_id(app, id, text, enabled, None::<&str>);
    let menu = Menu::new(app)?;
    if running && !live.sessions.is_empty() {
        for (i, session) in live.sessions.iter().take(6).enumerate() {
            menu.append(&item(&format!("session-{i}"), &live_line(session), true)?)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&item("open", "Open A2A", true)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item("monitoring", if running { "Monitoring: on" } else { "Monitoring: off" }, false)?)?;
    menu.append(&item("toggle", if running { "Stop monitoring" } else { "Start monitoring" }, true)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item("version", &format!("Version {}", app.package_info().version), false)?)?;
    menu.append(&item("exit", "Exit A2A (stops monitoring)", true)?)?;
    Ok(menu)
}

/// Personal history opens a few seconds after it is turned on. Waits until it records, at most 30 s: a slow computer
/// still finishes setting up.
fn wait_for_history(rt: &Runtime) {
    for _ in 0..30 {
        if matches!(cli(rt, &["personal", "status"]), Ok((_, text)) if text.contains("Recording. ")) {
            return;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "interrupted".to_string())
}

/// What the window shows: the reporter's own `status --json` (fixed values, no conversation content) and two settings.
#[derive(serde::Serialize)]
struct State {
    version: String,
    autostart: bool,
    /// How starting the server on this computer goes (`local_server::Step`).
    server_start: local_server::Step,
    /// The server is on this computer, so A2A can start it.
    server_here: bool,
    status: serde_json::Value,
}

#[derive(Default)]
struct ServerStart(Mutex<local_server::Step>);

fn server_step(app: &AppHandle, step: local_server::Step) {
    if let Ok(mut now) = app.state::<ServerStart>().0.lock() {
        *now = step;
    }
    let _ = app.emit_to("main", "server", step);
}

/// Starts the server this computer reports to, if it is on this computer and not running, and waits for it.
fn start_local_server(app: &AppHandle) -> Result<(), local_server::Step> {
    let port = runtime(app).ok().and_then(|rt| status_json(&rt).ok()).and_then(|s| s["server"]["url"].as_str().and_then(local_server::local_port));
    let Some(port) = port else { return Ok(()) };
    let result = local_server::start(port, |step| server_step(app, step));
    server_step(app, result.err().unwrap_or_default());
    result
}

/// The same without waiting: monitoring does not depend on it, and events are kept until the server answers.
fn start_local_server_behind(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || start_local_server(&app));
}

fn status_json(rt: &Runtime) -> Result<serde_json::Value, String> {
    let (_, text) = cli(rt, &["status", "--json"])?;
    text.lines().rev().find_map(|line| serde_json::from_str(line).ok()).ok_or_else(|| "the bundled reporter gave no status; reinstall A2A".to_string())
}

#[tauri::command]
async fn state(app: AppHandle) -> Result<State, String> {
    let rt = runtime(&app)?;
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let version = app.package_info().version.to_string();
    let server_start = app.state::<ServerStart>().0.lock().map(|step| *step).unwrap_or_default();
    blocking(move || {
        status_json(&rt).map(|status| {
            let server_here = status["server"]["url"].as_str().and_then(local_server::local_port).is_some();
            State { version, autostart, server_start, server_here, status }
        })
    })
    .await?
}

/// The full text status, for "Details".
#[tauri::command]
async fn details(app: AppHandle) -> Result<String, String> {
    let rt = runtime(&app)?;
    blocking(move || cli(&rt, &["status"]).map(|(_, text)| text)).await?
}

/// The fixed actions the window may ask for; nothing else reaches the command line.
#[tauri::command]
async fn action(app: AppHandle, name: String) -> Result<String, String> {
    if name == "start_server" {
        start_local_server_behind(&app);
        return Ok(String::new());
    }
    let rt = runtime(&app)?;
    let steps: Vec<Vec<&'static str>> = match name.as_str() {
        "start" => vec![vec!["start"]],
        "stop" => vec![vec!["stop"]],
        // No team server: events stay on this computer. Agents and history are separate choices.
        "local_only" => vec![vec!["local-only", "on"]],
        "connect_claude" => vec![vec!["connect", "--claude", "--no-autostart", "--yes"]],
        "connect_codex" => vec![vec!["connect", "--codex", "--no-autostart", "--yes"]],
        "connect_antigravity" => vec![vec!["connect", "--antigravity", "--no-autostart", "--yes"]],
        "unlink" => vec![vec!["unlink", "--yes"]],
        "personal_on" => vec![vec!["personal", "on", "--yes"]],
        "personal_off" => vec![vec!["personal", "off"]],
        // Only for agents the person connected: each changes that agent's telemetry settings (D-061, D-089).
        "usage_claude" => vec![vec!["usage", "enable", "--claude", "--yes"]],
        "usage_codex" => vec![vec!["usage", "enable", "--codex", "--yes"]],
        "usage_antigravity" => vec![vec!["usage", "enable", "--antigravity", "--yes"]],
        "usage_off" => vec![vec!["usage", "disable", "--yes"]],
        _ => return Err("unknown action".into()),
    };
    blocking(move || {
        let mut said = Vec::new();
        for step in steps {
            // On its own: a reporter that is slow to start does not hold the server up.
            if step == ["start"] {
                start_local_server_behind(&app);
            }
            let (code, text) = cli(&rt, &step)?;
            said.push(text);
            if code != 0 {
                return Err(said.join("\n"));
            }
            if step.starts_with(&["personal", "on"]) {
                wait_for_history(&rt);
            }
        }
        Ok(said.join("\n"))
    })
    .await?
}

/// The running `a2a.js link`, so that it can be cancelled; at most one.
#[derive(Default)]
struct Linking(Mutex<Option<Child>>);

fn stop_linking(app: &AppHandle) {
    if let Some(mut child) = app.state::<Linking>().0.lock().ok().and_then(|mut slot| slot.take()) {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn https_origin(address: &str) -> Option<String> {
    let url: tauri::Url = address.trim().parse().ok()?;
    let plain = url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.path() == "/" && url.query().is_none() && url.fragment().is_none();
    (plain && url.host_str().is_some()).then(|| url.origin().ascii_serialization())
}

/// The person's own browser. `A2A_DESKTOP_NO_BROWSER` (automated tests) leaves it alone.
fn open_in_browser(app: &AppHandle, url: &str) -> Result<(), String> {
    if std::env::var_os("A2A_DESKTOP_NO_BROWSER").is_some() {
        return Ok(());
    }
    app.opener().open_url(url, None::<&str>).map_err(|_| "the browser could not be opened".to_string())
}

/// Connects this computer: starts `a2a.js link`, opens the approval page in the person's own browser, and passes each
/// step on to the window. The secret and the enrollment code stay inside the reporter's process: neither its arguments
/// nor its output contain them.
#[tauri::command]
async fn link(app: AppHandle, server: String, label: String) -> Result<(), String> {
    let Some(origin) = https_origin(&server) else { return Err("invalid_server".into()) };
    let label = label.trim().to_string();
    if label.chars().count() > 40 || label.starts_with('-') || label.chars().any(char::is_control) {
        return Err("invalid_label".into());
    }
    let rt = runtime(&app)?;
    stop_linking(&app);
    let mut command = Command::new(&rt.node);
    command.arg(&rt.cli).args(["link", &origin, "--progress"]);
    if !label.is_empty() {
        command.args(["--label", &label]);
    }
    if let Some(root) = &rt.root {
        command.arg("--root").arg(root);
    }
    command.env_remove("A2A_DEV_TOKEN").creation_flags(NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = command.spawn().map_err(|_| "enrollment_failed".to_string())?;
    let Some(output) = child.stdout.take() else { return Err("enrollment_failed".into()) };
    if let Ok(mut slot) = app.state::<Linking>().0.lock() {
        *slot = Some(child);
    }
    std::thread::spawn(move || {
        let mut ended = false;
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(step) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            if step["step"] == "code" {
                // Only the approval page of the address the person entered is ever opened.
                if let Some(url) = step["url"].as_str().filter(|url| url.starts_with(&format!("{origin}/#connect="))) {
                    let _ = open_in_browser(&app, url);
                }
            } else {
                ended = true;
            }
            let _ = app.emit_to("main", "link", step);
        }
        if !ended {
            let _ = app.emit_to("main", "link", serde_json::json!({ "step": "failed", "reason": "stopped" }));
        }
    });
    Ok(())
}

#[tauri::command]
fn cancel_link(app: AppHandle) {
    stop_linking(&app);
}

/// Team use only: opens the dashboard of the server this computer is connected to, in the person's browser. A server on this
/// computer is started first, so that the browser never opens a page that cannot answer.
#[tauri::command]
async fn open_team_dashboard(app: AppHandle) -> Result<(), String> {
    let rt = runtime(&app)?;
    let starter = app.clone();
    blocking(move || start_local_server(&starter)).await?.map_err(str::to_string)?;
    let status = blocking(move || status_json(&rt)).await??;
    let Some(origin) = status["server"]["url"].as_str().and_then(https_origin) else { return Err("not connected to a server".into()) };
    open_in_browser(&app, &origin)
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<bool, String> {
    let launcher = app.autolaunch();
    if on { launcher.enable() } else { launcher.disable() }.map_err(|_| "the sign-in setting could not be changed".to_string())?;
    launcher.is_enabled().map_err(|_| "unknown".to_string())
}

/// The app's own page: setup, and what to do while there is no dashboard.
const START_PAGE: &str = "http://tauri.localhost/";

/// The dashboard's address with this run's key, as the reporter wrote it, if the reporter answers there. Read here, because
/// asking the reporter's command would take half a second each time the window opens.
fn dashboard(rt: &Runtime) -> Option<tauri::Url> {
    let text = std::fs::read_to_string(data_folder(rt)?.join("personal").join("viewer.json")).ok()?;
    let url = dashboard_url(serde_json::from_str::<serde_json::Value>(&text).ok()?["link"].as_str()?)?;
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], url.port()?));
    (reporter_running(rt) && std::net::TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok()).then_some(url)
}

/// Only `http://127.0.0.1:<port>/#<64 hex>` is ever opened.
fn dashboard_url(link: &str) -> Option<tauri::Url> {
    let url: tauri::Url = link.parse().ok()?;
    let key = url.fragment()?;
    let known = url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some() && url.path() == "/" && url.query().is_none() && url.username().is_empty() && url.password().is_none();
    (known && key.len() == 64 && key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).then_some(url)
}

/// Where the window may go: the app's own page and the dashboard at its present address. Everything else stays out of the
/// window, because the dashboard's page may ask for this app's actions (`capabilities/dashboard.json`).
fn may_show(url: &tauri::Url, dashboard: Option<&tauri::Url>) -> bool {
    url.as_str().starts_with(START_PAGE) || url.as_str() == "about:blank" || dashboard.is_some_and(|d| d.origin() == url.origin())
}

/// The dashboard's address that the app itself is about to open. It passes once without being read again: the reporter may be
/// writing a new address at that very moment, and the window would stay where it is.
#[derive(Default)]
struct Opening(Mutex<Option<tauri::Url>>);

fn opening(app: &AppHandle, url: &tauri::Url) {
    if let Ok(mut slot) = app.state::<Opening>().0.lock() {
        *slot = Some(url.clone());
    }
}

fn is_opening(app: &AppHandle, url: &tauri::Url) -> bool {
    app.state::<Opening>().0.lock().ok().and_then(|mut slot| slot.take_if(|own| own.origin() == url.origin())).is_some()
}

/// Shows the dashboard in the window that asks for it. An error means: not now, for example while the history opens.
#[tauri::command]
async fn open_dashboard(app: AppHandle) -> Result<(), String> {
    let rt = runtime(&app)?;
    let url = blocking(move || dashboard(&rt)).await?.ok_or("not ready")?;
    opening(&app, &url);
    app.get_webview_window("main").ok_or("no window")?.navigate(url).map_err(|_| "could not open".to_string())
}

/// Back to the app's own page, for example after monitoring was stopped.
#[tauri::command]
fn open_home(app: AppHandle) -> Result<(), String> {
    let url = START_PAGE.parse().map_err(|_| "unexpected address".to_string())?;
    app.get_webview_window("main").ok_or("no window")?.navigate(url).map_err(|_| "could not open".to_string())
}

#[tauri::command]
fn exit_app(app: AppHandle) {
    quit(&app);
}

/// The one window (D-094). It opens with the dashboard, or with the app's own page while there is none. It exists only while
/// it is open: closing it frees its WebView2 processes (about 200 MB), so the tray app idles small.
fn show_main(app: &AppHandle) {
    let window = match app.get_webview_window("main") {
        Some(window) => window,
        None => {
            let Some(mut config) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() else { return };
            let Ok(rt) = runtime(app) else { return };
            if let Some(url) = dashboard(&rt) {
                opening(app, &url);
                config.url = WebviewUrl::External(url);
            }
            let Ok(builder) = WebviewWindowBuilder::from_config(app, &config) else { return };
            let (inside, outside) = (app.clone(), app.clone());
            let builder = builder.on_navigation(move |url| is_opening(&inside, url) || may_show(url, dashboard(&rt).as_ref())).on_new_window(move |url, _| {
                // A link to GitHub or in an answer: the person's own browser, never this window.
                if url.scheme() == "https" || url.scheme() == "http" {
                    let _ = open_in_browser(&outside, url.as_str());
                }
                NewWindowResponse::Deny
            });
            let Ok(window) = builder.build() else { return };
            window
        }
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// "Exit A2A": stops monitoring, then the app. (Closing a window does neither.)
fn quit(app: &AppHandle) {
    stop_linking(app);
    if let Ok(rt) = runtime(app) {
        let _ = cli(&rt, &["stop"]);
    }
    app.exit(0);
}

fn main() {
    let context = tauri::generate_context!();
    if !may_run(&context.config().identifier, |name| std::env::var(name).ok()) {
        eprintln!("This is a test build of A2A. It runs only with its own folders: {}.", OWN_FOLDERS.join(", "));
        std::process::exit(3);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_opener::init())
        .manage(Linking::default()).manage(Opening::default())
        .manage(ServerStart::default())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![HIDDEN_ARG])))
        .invoke_handler(tauri::generate_handler![state, details, action, link, cancel_link, open_team_dashboard, open_dashboard, open_home, set_autostart, exit_app])
        .setup(|app| {
            let handle = app.handle().clone();
            let menu = tray_menu(app.handle(), false, &Live::default())?;
            let tray = TrayIconBuilder::with_id("a2a")
                .icon(app.default_window_icon().cloned().ok_or("no icon")?)
                .tooltip("A2A")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    id if id == "open" || id.starts_with("session-") => show_main(app),
                    "toggle" => {
                        let app = app.clone();
                        std::thread::spawn(move || {
                            if let Ok(rt) = runtime(&app) {
                                if reporter_running(&rt) {
                                    let _ = cli(&rt, &["stop"]);
                                } else {
                                    start_local_server_behind(&app);
                                    let _ = cli(&rt, &["start"]);
                                    // The dashboard too, as with the button in the window.
                                    let window = app.clone();
                                    let _ = app.run_on_main_thread(move || show_main(&window));
                                }
                            }
                        });
                    }
                    "exit" => quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // Start monitoring once set up; then keep the tray current: the reporter's small live file every 3 s, its pipe
            // every 9 s. The menu is only replaced when something changed, so an open menu is left alone.
            std::thread::spawn(move || {
                let Ok(rt) = runtime(&handle) else { return };
                start_local_server_behind(&handle);
                if configured(&rt) && !reporter_running(&rt) {
                    let _ = cli(&rt, &["start"]);
                }
                let mut shown: Option<(bool, Live)> = None;
                let mut running = false;
                // Starting a reporter that ended unexpectedly again (D-085); `since` is when it was last seen to start.
                let (mut tries, mut tried, mut since) = (0u32, Instant::now(), Instant::now());
                for round in 0u64.. {
                    if round % 3 == 0 {
                        let runs = reporter_running(&rt);
                        if runs && !running {
                            since = Instant::now();
                        }
                        running = runs;
                        if running && since.elapsed() > Duration::from_secs(300) {
                            tries = 0;
                        }
                        if !running && configured(&rt) && !stopped_on_purpose(&rt) && tried.elapsed() >= restart_wait(tries) {
                            tries += 1;
                            tried = Instant::now();
                            let _ = cli(&rt, &["start"]);
                            running = reporter_running(&rt);
                            since = Instant::now();
                        }
                    }
                    let now = (running, if running { live(&rt) } else { Live::default() });
                    if shown.as_ref() != Some(&now) {
                        let text = if !running { "A2A: not monitoring".to_string() } else { live_summary(&now.1).map_or("A2A: monitoring".to_string(), |s| format!("A2A: {s}")) };
                        let _ = tray.set_tooltip(Some(text));
                        if let Ok(menu) = tray_menu(&handle, now.0, &now.1) {
                            let _ = tray.set_menu(Some(menu));
                        }
                        shown = Some(now);
                    }
                    std::thread::sleep(Duration::from_secs(3));
                }
            });

            if !std::env::args().any(|a| a == HIDDEN_ARG) {
                show_main(app.handle());
            }
            Ok(())
        })
        .build(context)
        .expect("A2A could not start")
        .run(|_app, event| {
            // Closing the last window does not end A2A: monitoring goes on and the tray stays. Only "Exit A2A"
            // (app.exit, which carries an exit code) ends it.
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                api.prevent_exit();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_test_build_never_runs_on_the_real_data() {
        let own = |root: &'static str, missing: &'static str| move |name: &str| match name {
            _ if name == missing => None,
            "USERPROFILE" => Some(r"C:\Users\Kim".to_string()),
            "A2A_DESKTOP_ROOT" => Some(root.to_string()),
            _ => Some(r"D:\test\agent".to_string()),
        };
        assert!(may_run("app.a2a.desktop", |_| None), "the installed app needs no variables");
        assert!(may_run("app.a2a.desktop.test", own(r"D:\test\a2a", "")));
        for name in OWN_FOLDERS {
            assert!(!may_run("app.a2a.desktop.test", own(r"D:\test\a2a", name)), "without {name}");
        }
        for real in [r"C:\Users\Kim\.a2a", "c:/users/kim/.A2A/", "relative", ""] {
            assert!(!may_run("app.a2a.desktop.test", own(real, "")), "{real}");
        }
    }

    #[test]
    fn the_window_shows_only_the_apps_page_and_the_dashboard_of_this_run() {
        let key = "0123456789abcdef".repeat(4);
        let here = dashboard_url(&format!("http://127.0.0.1:8796/#{key}")).unwrap();
        for wrong in ["http://127.0.0.1:8796/", "https://127.0.0.1:8796/#", "http://localhost:8796/#", "http://127.0.0.1.example.com:8796/#", "http://a@127.0.0.1:8796/#", "http://127.0.0.1:8796/x#", "http://127.0.0.1:8796/?q#", "file:///C:/x#", "http://127.0.0.1/#"] {
            assert!(dashboard_url(&format!("{wrong}{}", if wrong.ends_with('#') { &key } else { "" })).is_none(), "{wrong}");
        }
        assert!(dashboard_url(&format!("http://127.0.0.1:8796/#{}", key.to_uppercase())).is_none());
        let url = |text: &str| text.parse::<tauri::Url>().unwrap();
        for good in ["http://tauri.localhost/", "http://tauri.localhost/index.html", "http://127.0.0.1:8796/", "http://127.0.0.1:8796/#session=x"] {
            assert!(may_show(&url(good), Some(&here)), "{good}");
        }
        for bad in ["http://127.0.0.1:8797/", "http://localhost:8796/", "http://tauri.localhost.example.com/", "https://github.com/", "file:///C:/x", "javascript:alert(1)", "data:text/html,x"] {
            assert!(!may_show(&url(bad), Some(&here)), "{bad}");
        }
        assert!(!may_show(&url("http://127.0.0.1:8796/"), None), "nothing is there: another program could take the address");
    }

    #[test]
    fn a_reporter_that_keeps_ending_is_started_ever_more_rarely() {
        let waits: Vec<u64> = (0..6).map(|n| restart_wait(n).as_secs()).collect();
        assert_eq!(waits, [0, 30, 60, 300, 300, 300]);
    }

    #[test]
    fn tray_texts_name_agent_project_and_state_only() {
        let live: Live = serde_json::from_str(r#"{"v":1,"at":"x","counts":{"working":2,"needs_approval":1,"your_turn":0,"failed":0},"sessions":[{"provider":"codex","project":"R&D","state":"needs_approval","since":"x"},{"provider":"new","project":null,"state":"later","since":"x"}]}"#).unwrap();
        assert_eq!(live_summary(&live).as_deref(), Some("1 needs approval, 2 working"));
        assert_eq!(live_line(&live.sessions[0]), "Codex · R&&D: needs approval");
        assert_eq!(live_line(&live.sessions[1]), "Agent: active");
        assert_eq!(live_summary(&Live::default()), None);
        assert!(serde_json::from_str::<Live>("{}").is_err());
    }
}
