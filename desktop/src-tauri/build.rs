fn main() {
    // Named, so that each page gets only the commands its capability lists (D-094).
    let commands = &["state", "details", "action", "link", "cancel_link", "open_team_dashboard", "open_dashboard", "open_home", "set_autostart", "exit_app"];
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands))).expect("the app could not be prepared");
}
