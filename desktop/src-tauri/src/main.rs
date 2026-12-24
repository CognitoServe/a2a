//! A2A desktop client (D-067): a tray icon, one small status window and the bundled reporter.
//!
//! The reporter is the same Node.js program as before, shipped with its own `node.exe` under `runtime\`. This shell never
//! reads conversation content: it runs fixed `a2a.js` commands (status, start, stop, local-only, connect, setup, personal)
//! and opens the local personal-history viewer in a second window. Closing a window does not stop monitoring; the
//! tray stays until "Exit A2A", which also stops the reporter.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

/// CREATE_NO_WINDOW: the CLI runs without a console window flashing up.
const NO_WINDOW: u32 = 0x0800_0000;
const HIDDEN_ARG: &str = "--hidden";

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

#[derive(serde::Serialize)]
struct State {
    version: String,
    running: bool,
    configured: bool,
    autostart: bool,
    status: String,
}

#[tauri::command]
async fn state(app: AppHandle) -> Result<State, String> {
    let rt = runtime(&app)?;
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let version = app.package_info().version.to_string();
    blocking(move || {
        let status = cli(&rt, &["status"]).map(|(_, t)| t).unwrap_or_else(|e| e);
        State { version, running: reporter_running(&rt), configured: configured(&rt), autostart, status }
    })
    .await
}

/// The fixed actions the window may ask for; nothing else reaches the command line.
#[tauri::command]
async fn action(app: AppHandle, name: String) -> Result<String, String> {
    let rt = runtime(&app)?;
    let steps: Vec<Vec<&'static str>> = match name.as_str() {
        "start" => vec![vec!["start"]],
        "stop" => vec![vec!["stop"]],
        // No team server: keep events on this computer. History goes on (and is waited for) before the hooks:
        // a turn that arrives while it is still opening would not be recorded.
        "local_only" => vec![vec!["local-only", "on"], vec!["personal", "on", "--yes"], vec!["connect", "--no-autostart", "--yes"]],
        "connect" => vec![vec!["connect", "--no-autostart", "--yes"]],
        "personal_on" => vec![vec!["personal", "on", "--yes"]],
        "personal_off" => vec![vec!["personal", "off"]],
        _ => return Err("unknown action".into()),
    };
    blocking(move || {
        let mut said = Vec::new();
        for step in steps {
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

/// Join a team server with the address and one-time code from its dashboard. Validated here as well as by the CLI.
#[tauri::command]
async fn join_team(app: AppHandle, server: String, code: String) -> Result<String, String> {
    let server = server.trim().to_string();
    let code = code.trim().to_string();
    let server_ok = server.starts_with("https://") && server.len() <= 200 && !server.chars().any(|c| c.is_whitespace() || c == '"');
    let code_ok = !code.is_empty() && !code.starts_with('-') && code.len() <= 128 && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !server_ok || !code_ok {
        return Err("Enter the https:// address and the code exactly as your team's dashboard shows them.".into());
    }
    let rt = runtime(&app)?;
    blocking(move || {
        let (code_out, text) = cli(&rt, &["setup", &server, &code, "--keep-queued", "--yes"])?;
        if code_out == 0 { Ok(text) } else { Err(text) }
    })
    .await?
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<bool, String> {
    let launcher = app.autolaunch();
    if on { launcher.enable() } else { launcher.disable() }.map_err(|_| "the sign-in setting could not be changed".to_string())?;
    launcher.is_enabled().map_err(|_| "unknown".to_string())
}

#[tauri::command]
async fn open_history(app: AppHandle) -> Result<(), String> {
    let rt = runtime(&app)?;
    let (code, text) = blocking(move || cli(&rt, &["personal", "open", "--print"])).await??;
    let link = text.lines().map(str::trim).find(|l| l.starts_with("http://127.0.0.1:")).map(str::to_string);
    let Some(link) = link.filter(|_| code == 0) else { return Err(text) };
    let url: tauri::Url = link.parse().map_err(|_| "unexpected viewer link".to_string())?;
    if url.host_str() != Some("127.0.0.1") || url.scheme() != "http" {
        return Err("unexpected viewer link".into());
    }
    // A remote page in its own window: it gets no access to this app's commands.
    if let Some(window) = app.get_webview_window("history") {
        window.navigate(url).map_err(|_| "could not open".to_string())?;
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "history", WebviewUrl::External(url))
        .title("A2A personal history")
        .inner_size(1280.0, 820.0)
        .build()
        .map(|_| ())
        .map_err(|_| "could not open the history window".into())
}

#[tauri::command]
fn exit_app(app: AppHandle) {
    quit(&app);
}

/// The status window exists only while it is open: closing it frees its WebView2 processes (about 200 MB), so the
/// tray app idles small. It is built again from the configuration when opened.
fn show_main(app: &AppHandle) {
    let window = match app.get_webview_window("main") {
        Some(window) => window,
        None => {
            let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() else { return };
            let Ok(builder) = WebviewWindowBuilder::from_config(app, &config) else { return };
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
    if let Ok(rt) = runtime(app) {
        let _ = cli(&rt, &["stop"]);
    }
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![HIDDEN_ARG])))
        .invoke_handler(tauri::generate_handler![state, action, join_team, set_autostart, open_history, exit_app])
        .setup(|app| {
            let handle = app.handle().clone();
            let open = MenuItem::with_id(app, "open", "Open A2A", true, None::<&str>)?;
            let history = MenuItem::with_id(app, "history", "Open personal history", true, None::<&str>)?;
            let monitoring = MenuItem::with_id(app, "monitoring", "Monitoring: checking…", false, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "Start monitoring", true, None::<&str>)?;
            let version = MenuItem::with_id(app, "version", format!("Version {}", app.package_info().version), false, None::<&str>)?;
            let exit = MenuItem::with_id(app, "exit", "Exit A2A (stops monitoring)", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &history, &PredefinedMenuItem::separator(app)?, &monitoring, &toggle, &PredefinedMenuItem::separator(app)?, &version, &exit])?;
            let tray = TrayIconBuilder::with_id("a2a")
                .icon(app.default_window_icon().cloned().ok_or("no icon")?)
                .tooltip("A2A")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "history" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if open_history(app.clone()).await.is_err() {
                                show_main(&app);
                            }
                        });
                    }
                    "toggle" => {
                        let app = app.clone();
                        std::thread::spawn(move || {
                            if let Ok(rt) = runtime(&app) {
                                let _ = cli(&rt, &[if reporter_running(&rt) { "stop" } else { "start" }]);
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

            // Start monitoring once set up; refresh the tray's state every 10 s (a pipe listing, no Node.js run).
            std::thread::spawn(move || {
                let Ok(rt) = runtime(&handle) else { return };
                if configured(&rt) && !reporter_running(&rt) {
                    let _ = cli(&rt, &["start"]);
                }
                loop {
                    let running = reporter_running(&rt);
                    let _ = monitoring.set_text(if running { "Monitoring: on" } else { "Monitoring: off" });
                    let _ = toggle.set_text(if running { "Stop monitoring" } else { "Start monitoring" });
                    let _ = tray.set_tooltip(Some(if running { "A2A: monitoring" } else { "A2A: not monitoring" }));
                    std::thread::sleep(Duration::from_secs(10));
                }
            });

            if !std::env::args().any(|a| a == HIDDEN_ARG) {
                show_main(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("A2A could not start")
        .run(|_app, event| {
            // Closing the last window does not end A2A: monitoring goes on and the tray stays. Only "Exit A2A"
            // (app.exit, which carries an exit code) ends it.
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                api.prevent_exit();
            }
        });
}
