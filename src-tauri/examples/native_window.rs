//! Test-only WebView2 and WKWebView driver. Never bundled with ADE.
#[path = "../src/application.rs"]
mod application;

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Listener, Manager, webview::PageLoadEvent};

fn main() {
    let home = std::path::PathBuf::from(std::env::var_os("ADE_HOME").expect("isolated ADE_HOME"));
    assert!(home.join(".native-test").is_file());
    let resume = match std::env::args().nth(1).as_deref() {
        Some("edit") => false,
        Some("resume") => true,
        _ => panic!("expected edit or resume"),
    };
    let started = AtomicBool::new(false);
    application::builder()
        .on_page_load(move |view, load| {
            let url = load.url();
            let local = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                || (cfg!(windows)
                    && matches!(url.scheme(), "http" | "https")
                    && url.host_str() == Some("tauri.localhost")
                    && url.port().is_none());
            if view.label() != "main"
                || load.event() != PageLoadEvent::Finished
                || !local
                || started.swap(true, Ordering::SeqCst)
            {
                return;
            }
            let app = view.app_handle().clone();
            view.app_handle().once("ade-native-result", move |event| {
                println!("{}", event.payload());
                app.state::<ade_core::Core>().shutdown();
                app.exit(0);
            });
            let script = include_str!("../../tests/native-journey.js");
            let mac = cfg!(target_os = "macos");
            view.eval(format!(
                r#"{script}
                nativeJourney({resume}, {mac})
                  .then(value => ({{value}}), error => ({{error: String(error)}}))
                  .then(payload => window.__TAURI_INTERNALS__.invoke('plugin:event|emit',
                    {{event: 'ade-native-result', payload}}))"#
            ))
            .expect("start journey");
        })
        .run(tauri::generate_context!())
        .expect("start test window");
}
