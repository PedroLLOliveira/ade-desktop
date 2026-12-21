#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use ade_core::{Core, default_home};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Emitter, Manager};

const VERSION_TAG: &str = concat!("ADE_DESKTOP_VERSION=", env!("CARGO_PKG_VERSION"), "\n");

#[tauri::command]
async fn dispatch(
    core: tauri::State<'_, Core>,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    let result = core
        .dispatch(&action, payload)
        .await
        .map_err(|e| format!("{e:#}"))?;
    if action == "webPreviewOpen" {
        let url = result["url"]
            .as_str()
            .ok_or("URL do preview indisponível")?;
        #[cfg(target_os = "windows")]
        let mut opener = {
            let mut command = tokio::process::Command::new("rundll32.exe");
            command.arg("url.dll,FileProtocolHandler");
            command
        };
        #[cfg(target_os = "macos")]
        let mut opener = tokio::process::Command::new("open");
        #[cfg(all(unix, not(target_os = "macos")))]
        let mut opener = tokio::process::Command::new("xdg-open");
        let mut child = opener
            .arg(url)
            .spawn()
            .map_err(|e| format!("Falha ao abrir navegador: {e}"))?;
        tauri::async_runtime::spawn(async move {
            let _ = child.wait().await;
        });
    }
    Ok(result)
}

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
    // Desktop launchers often omit the user's local CLI directory.
    #[cfg(unix)]
    if let (Some(path), Some(home)) = (std::env::var_os("PATH"), std::env::var_os("HOME")) {
        let mut paths = std::env::split_paths(&path).collect::<Vec<_>>();
        let home = std::path::PathBuf::from(home);
        paths.extend([
            home.join(".local/bin"),
            home.join(".cargo/bin"),
            "/opt/homebrew/bin".into(),
            "/usr/local/bin".into(),
        ]);
        if let Ok(versions) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut dirs: Vec<_> = versions.flatten().map(|e| e.path().join("bin")).collect();
            dirs.sort();
            paths.extend(dirs.into_iter().rev());
        }
        if let Ok(combined) = std::env::join_paths(paths) {
            // No other thread exists before Builder initialization.
            unsafe { std::env::set_var("PATH", combined) };
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let pending = Arc::new(Mutex::new(HashMap::new()));
            let core = Core::new(
                &default_home()?,
                Arc::new(move |event, value| {
                    // "event" only invalidates a view. Every row is already in
                    // SQLite, and consumers fetch by sequence. Keep the latest
                    // cursor per run and let the timer go idle between bursts.
                    if event == "event"
                        && let Some(id) = value["id"].as_str()
                    {
                        let mut batch = pending.lock().unwrap_or_else(|e| e.into_inner());
                        let schedule = batch.is_empty();
                        batch.insert(id.to_owned(), value);
                        drop(batch);
                        if schedule {
                            let pending = pending.clone();
                            let window = handle.clone();
                            tauri::async_runtime::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(65)).await;
                                let events = std::mem::take(
                                    &mut *pending.lock().unwrap_or_else(|e| e.into_inner()),
                                );
                                for notification in events.into_values() {
                                    let _ = window.emit("ade:event", notification);
                                }
                            });
                        }
                        return;
                    }
                    let _ = handle.emit(&format!("ade:{event}"), value);
                }),
            )?;
            app.manage(core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![dispatch])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Core>().shutdown();
            }
        })
        .run(tauri::generate_context!())
        .expect("Falha ao iniciar o ADE");
}
