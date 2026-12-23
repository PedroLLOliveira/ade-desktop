#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod application;

const VERSION_TAG: &str = concat!("ADE_DESKTOP_VERSION=", env!("CARGO_PKG_VERSION"), "\n");

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--version" | "-V") => {
            println!("ADE {}", env!("CARGO_PKG_VERSION"));
            return;
        }
        Some("--version-tag") => {
            print!("{VERSION_TAG}");
            return;
        }
        _ => {}
    }
    application::builder()
        .run(tauri::generate_context!())
        .expect("Falha ao iniciar o ADE");
}
