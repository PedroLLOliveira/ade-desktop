//! Standalone benchmark host. The application has no benchmark command or alternate frontend.
#[path = "../src/application.rs"]
mod application;

use serde_json::Value;
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use tauri::{Listener, Manager};

fn main() {
    let started = Instant::now();
    let home = std::path::PathBuf::from(std::env::var_os("ADE_HOME").expect("isolated profile"));
    assert!(home.join(".ade-comparison").is_file());
    let app = application::builder()
        .build(tauri::generate_context!())
        .expect("comparison host");
    let ready = Arc::new(OnceLock::new());
    let mark = ready.clone();
    app.once("comparison-ready", move |_| {
        let _ = mark.set(started.elapsed().as_secs_f64() * 1000.);
    });
    let handle = app.handle().clone();
    app.once("comparison-finished", move |event| {
        let mut result: Value = serde_json::from_str(event.payload()).expect("comparison result");
        result["startupMs"] = serde_json::json!(ready.get());
        println!("{result}");
        handle.state::<ade_core::Core>().shutdown();
        handle.exit(0);
    });
    app.run(|_, _| {});
}
