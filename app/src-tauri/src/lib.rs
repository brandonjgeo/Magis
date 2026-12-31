//! Magis desktop shell.
//!
//! The shell owns the window and the engine process. The engine is the Python GDAL
//! sidecar (`python -m magis_engine.rpc`), which speaks newline-delimited JSON-RPC 2.0
//! over stdin/stdout. Requests from the UI arrive through the `engine_call` command;
//! notifications from the engine (job progress, plan steps) are re-emitted to the UI
//! as `engine-event`. If the engine exits, the shell restarts it and emits
//! `engine-status`. Files dropped on the window are sent to the UI as `files-dropped`.

mod enterprise;

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

struct Engine {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pending: Pending,
    next_id: AtomicU64,
    project: Mutex<Option<String>>,
    restarts: AtomicU64,
}

/// Methods that can run for a long time in the foreground (the rest answer quickly).
fn timeout_for(method: &str) -> Duration {
    match method {
        "tools.run" | "assistant.plan" | "assistant.run" | "project.package" | "share.publish"
        | "layout.export" | "project.open" | "project.save" => Duration::from_secs(60 * 30),
        _ => Duration::from_secs(120),
    }
}

/// Where the engine package lives: MAGIS_ENGINE_DIR, the bundled resources, or the source tree.
pub(crate) fn engine_dir(app: &AppHandle) -> PathBuf {
    if let Ok(d) = std::env::var("MAGIS_ENGINE_DIR") {
        return PathBuf::from(d);
    }
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("engine");
    if cfg!(debug_assertions) && source.join("pixi.toml").exists() {
        return source;
    }
    if let Ok(res) = app.path().resource_dir() {
        let d = res.join("engine");
        if d.join("pixi.toml").exists() {
            // Windows installs Magis in a folder the user can write to. A macOS .app (and a Linux
            // package) can't be written to, and pixi makes the engine's environment beside pixi.toml,
            // so there the engine is copied to the app's data folder once per version.
            if cfg!(not(windows)) {
                if let Ok(data) = app.path().app_local_data_dir() {
                    if let Ok(w) = writable_engine(&d, &data.join("engine"), &app.package_info().version.to_string()) {
                        return w;
                    }
                }
            }
            return d;
        }
    }
    source
}

/// A copy of the bundled engine in `to`, refreshed when the app's version changes. The `.pixi`
/// environment already there is kept, so an update doesn't download GDAL and Python again
/// unless pixi.lock changed.
#[cfg_attr(windows, allow(dead_code))]
fn writable_engine(from: &Path, to: &Path, version: &str) -> std::io::Result<PathBuf> {
    let stamp = to.join(".magis-version");
    if std::fs::read_to_string(&stamp).map(|s| s.trim() == version).unwrap_or(false) && to.join("pixi.toml").exists() {
        return Ok(to.to_path_buf());
    }
    std::fs::create_dir_all(to)?;
    for sub in ["magis_engine", "magis"] {
        let _ = std::fs::remove_dir_all(to.join(sub)); // files removed in this version go too
    }
    copy_tree(from, to)?;
    std::fs::write(&stamp, version)?;
    Ok(to.to_path_buf())
}

#[cfg_attr(windows, allow(dead_code))]
fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let name = e.file_name();
        if name == ".pixi" || name == "__pycache__" {
            continue;
        }
        let dest = to.join(&name);
        if e.file_type()?.is_dir() {
            std::fs::create_dir_all(&dest)?;
            copy_tree(&e.path(), &dest)?;
        } else {
            std::fs::copy(e.path(), &dest)?;
        }
    }
    Ok(())
}

/// Apps opened from the Finder or the Dock get a short PATH without Homebrew or pixi, so add the
/// places they install to (pixi itself, Node.js for Magis Enterprise). Other systems are left as they are.
fn widen_path() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = vec![PathBuf::from(&home).join(".pixi").join("bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()];
    if let Some(p) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&p));
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| seen.insert(d.clone()));
    if let Ok(p) = std::env::join_paths(dirs) {
        std::env::set_var("PATH", p);
    }
}

fn engine_command(dir: &Path, project: Option<&str>) -> Command {
    let mut cmd = if let Ok(py) = std::env::var("MAGIS_PYTHON") {
        let mut c = Command::new(py);
        c.args(["-m", "magis_engine.rpc"]);
        c
    } else {
        let mut c = Command::new("pixi");
        c.arg("run")
            .arg("--manifest-path")
            .arg(dir.join("pixi.toml"))
            .args(["python", "-m", "magis_engine.rpc"]);
        c
    };
    if let Some(p) = project {
        cmd.arg("--project").arg(p);
    }
    cmd.current_dir(dir)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn start_engine(app: &AppHandle) -> Result<(), String> {
    let engine = app.state::<Arc<Engine>>().inner().clone();
    let dir = engine_dir(app);
    let project = engine.project.lock().unwrap().clone();
    let mut child = engine_command(&dir, project.as_deref())
        .spawn()
        .map_err(|e| format!("Could not start the Magis engine in {}: {e}. Install pixi (https://pixi.sh) or set MAGIS_PYTHON.", dir.display()))?;
    let stdout = child.stdout.take().ok_or("engine has no stdout")?;
    *engine.stdin.lock().unwrap() = child.stdin.take();
    *engine.child.lock().unwrap() = Some(child);

    let app2 = app.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Ok(msg) = serde_json::from_str::<Value>(line) else { continue };
            if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                if let Some(tx) = engine.pending.lock().unwrap().remove(&id) {
                    let _ = tx.send(msg);
                }
            } else if let Some(method) = msg.get("method").and_then(Value::as_str) {
                if method == "engine.ready" {
                    let _ = app2.emit("engine-status", json!({ "status": "ready" }));
                }
                let _ = app2.emit("engine-event", json!({ "method": method, "params": msg.get("params").cloned().unwrap_or(Value::Null) }));
            }
        }
        // The engine stopped: fail what is waiting, then restart it.
        for (_, tx) in engine.pending.lock().unwrap().drain() {
            let _ = tx.send(json!({ "error": { "code": -32001, "message": "The Magis engine stopped while working on this. It is restarting." } }));
        }
        *engine.stdin.lock().unwrap() = None;
        if let Some(mut c) = engine.child.lock().unwrap().take() {
            let _ = c.wait();
        }
        let _ = app2.emit("engine-status", json!({ "status": "stopped" }));
        let n = engine.restarts.fetch_add(1, Ordering::SeqCst) + 1;
        if n > 5 {
            let _ = app2.emit("engine-status", json!({ "status": "failed", "message": "The engine keeps stopping. See the terminal output." }));
            return;
        }
        std::thread::sleep(Duration::from_millis(800 * n));
        match start_engine(&app2) {
            Ok(()) => {
                let _ = app2.emit("engine-status", json!({ "status": "restarted" }));
            }
            Err(e) => {
                let _ = app2.emit("engine-status", json!({ "status": "failed", "message": e }));
            }
        }
    });
    Ok(())
}

#[tauri::command]
async fn engine_call(engine: State<'_, Arc<Engine>>, method: String, params: Option<Value>) -> Result<Value, String> {
    request(engine.inner(), method, params).await
}

async fn request(engine: &Arc<Engine>, method: String, params: Option<Value>) -> Result<Value, String> {
    let id = engine.next_id.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = oneshot::channel();
    engine.pending.lock().unwrap().insert(id, tx);
    let line = serde_json::to_string(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params.unwrap_or(json!({})) }))
        .map_err(|e| e.to_string())?;
    {
        let mut guard = engine.stdin.lock().unwrap();
        let Some(stdin) = guard.as_mut() else {
            engine.pending.lock().unwrap().remove(&id);
            return Err("The Magis engine is starting. Try again in a moment.".into());
        };
        if let Err(e) = stdin.write_all(line.as_bytes()).and_then(|_| stdin.write_all(b"\n")).and_then(|_| stdin.flush()) {
            engine.pending.lock().unwrap().remove(&id);
            return Err(format!("Could not reach the Magis engine: {e}"));
        }
    }
    match tokio::time::timeout(timeout_for(&method), rx).await {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(_)) => Err("The Magis engine stopped.".into()),
        Err(_) => {
            engine.pending.lock().unwrap().remove(&id);
            Err(format!("{method} timed out"))
        }
    }
}

#[tauri::command]
fn engine_restart(app: AppHandle, engine: State<'_, Arc<Engine>>) -> Result<(), String> {
    engine.restarts.store(0, Ordering::SeqCst);
    if let Some(mut c) = engine.child.lock().unwrap().take() {
        let _ = c.kill(); // the reader thread sees EOF and restarts the engine
        return Ok(());
    }
    start_engine(&app)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // settings from before the rename: GISPRO_* environment variables still work, as their MAGIS_* names
    for (k, v) in std::env::vars() {
        if let Some(rest) = k.strip_prefix("GISPRO_") {
            let n = format!("MAGIS_{rest}");
            if std::env::var_os(&n).is_none() {
                std::env::set_var(n, v);
            }
        }
    }
    widen_path();
    // A .magis path on the command line (file association or `magis path.magis`) opens at start.
    let project = std::env::args().skip(1).find(|a| { let a = a.to_lowercase(); a.ends_with(".magis") || a.ends_with(".gispro") });
    // `magis --enterprise`: the Magis Enterprise window, with the portal running on this computer
    let enterprise_mode = std::env::args().any(|a| a == "--enterprise");
    if enterprise_mode {
        enterprise::set_app_id(); // before any window exists
    }
    let engine = Arc::new(Engine {
        stdin: Mutex::new(None),
        child: Mutex::new(None),
        pending: Arc::new(Mutex::new(HashMap::new())),
        next_id: AtomicU64::new(1),
        project: Mutex::new(project),
        restarts: AtomicU64::new(0),
    });

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(engine)
        .manage(Arc::new(enterprise::Portal::new()))
        .invoke_handler(tauri::generate_handler![engine_call, engine_restart, enterprise::enterprise_status, enterprise::local_enterprise, enterprise::open_local_enterprise, enterprise::enterprise_restart])
        .setup(move |app| {
            if enterprise_mode {
                tauri::WebviewWindowBuilder::new(app, "enterprise", tauri::WebviewUrl::App("enterprise.html".into()))
                    .title("Magis Enterprise")
                    .inner_size(1280.0, 860.0)
                    .min_inner_size(900.0, 600.0)
                    .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/enterprise.png"))?)?
                    // a download the portal can't save with a Save As window goes to Downloads, never over another file
                    .on_download(|wv, ev| {
                        if let tauri::webview::DownloadEvent::Requested { destination, .. } = ev {
                            if let Ok(dir) = wv.app_handle().path().download_dir() {
                                let name = destination.file_name().map(|n| n.to_owned()).unwrap_or_else(|| "download".into());
                                let p = std::path::Path::new(&name);
                                let (stem, ext) = (p.file_stem().unwrap_or_default().to_string_lossy().to_string(), p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
                                let mut target = dir.join(&name);
                                let mut i = 1;
                                while target.exists() { target = dir.join(format!("{stem} ({i}){ext}")); i += 1; }
                                *destination = target;
                            }
                        }
                        true
                    })
                    .build()?;
                let h = app.handle().clone();
                let dir = engine_dir(&h);
                std::thread::spawn(move || {
                    if let Err(e) = enterprise::start(&h, dir) {
                        *h.state::<Arc<enterprise::Portal>>().log.lock().unwrap() = vec![e];
                        *h.state::<Arc<enterprise::Portal>>().state.lock().unwrap() = "failed".into();
                    }
                });
                return Ok(());
            }
            let main = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("no main window in tauri.conf.json")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), &main)?.build()?;
            if std::env::args().any(|a| a == "--smoke") {
                smoke(app.handle().clone());
            }
            if let Err(e) = start_engine(app.handle()) {
                eprintln!("{e}");
                let h = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(2));
                    let _ = h.emit("engine-status", json!({ "status": "failed", "message": e }));
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // closing the Enterprise window stops the portal it started
            tauri::WindowEvent::Destroyed if window.label() == "enterprise" => {
                if let Some(p) = window.app_handle().try_state::<Arc<enterprise::Portal>>() {
                    p.stop();
                }
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                let list: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
                let _ = window.emit("files-dropped", list);
            }
            // only the main window owns the engine; a popped-out attribute table closes with it
            tauri::WindowEvent::Destroyed if window.label() == "main" => {
                for (label, w) in window.app_handle().webview_windows() {
                    if label != "main" {
                        let _ = w.destroy();
                    }
                }
                if let Some(engine) = window.app_handle().try_state::<Arc<Engine>>() {
                    engine.restarts.store(99, Ordering::SeqCst); // do not restart on shutdown
                    if let Some(mut c) = engine.child.lock().unwrap().take() {
                        let _ = c.kill();
                    }
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running Magis");
}

/// `magis --smoke`: start the engine, make a few real calls through the bridge, print them, exit.
fn smoke(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let engine = app.state::<Arc<Engine>>().inner().clone();
        let mut code = 1;
        for _ in 0..120 {
            match request(&engine, "engine.info".into(), None).await {
                Ok(v) if v.get("result").is_some() => {
                    println!("engine.info: {}", v["result"]);
                    let st = request(&engine, "project.state".into(), None).await.unwrap_or_default();
                    let layers = st["result"]["layers"].as_array().map(|a| a.len()).unwrap_or(0);
                    println!("project: {} with {layers} layers", st["result"]["name"]);
                    let tools = request(&engine, "tools.list".into(), None).await.unwrap_or_default();
                    let n: usize = tools["result"].as_array().map(|c| c.iter().map(|g| g["tools"].as_array().map_or(0, |t| t.len())).sum()).unwrap_or(0);
                    println!("tools: {n}");
                    code = if layers > 0 && n > 0 { 0 } else { 2 };
                    break;
                }
                _ => tokio::time::sleep(Duration::from_millis(500)).await,
            }
        }
        if let Some(engine) = app.try_state::<Arc<Engine>>() {
            engine.restarts.store(99, Ordering::SeqCst);
            if let Some(mut c) = engine.child.lock().unwrap().take() {
                let _ = c.kill();
            }
        }
        app.exit(code);
    });
}
