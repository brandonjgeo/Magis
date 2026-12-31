//! Magis Enterprise on this computer.
//!
//! `magis --enterprise` (the "Magis Enterprise" shortcut the installer can add) starts the
//! portal server (`node enterprise/server/server.mjs`) and shows it in its own window. Node.js
//! comes from MAGIS_NODE, the PATH, or the engine's optional pixi environment `enterprise`
//! (installed on first use). The portal keeps its accounts and content in
//! ~/.magis/enterprise and runs while its window is open. If a portal already answers on the
//! port, the window just opens it.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

pub const PORT: u16 = 8790;

pub struct Portal {
    pub child: Mutex<Option<Child>>,
    pub log: Arc<Mutex<Vec<String>>>,
    pub state: Mutex<String>,
}

impl Portal {
    pub fn new() -> Self {
        Portal { child: Mutex::new(None), log: Arc::new(Mutex::new(Vec::new())), state: Mutex::new("idle".into()) }
    }
    pub fn stop(&self) {
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let _ = c.kill();
        }
    }
}

/// The enterprise folder: MAGIS_ENTERPRISE_DIR, the source tree in development, or the installed copy.
/// A path without Windows' `\\?\` prefix, which Tauri's resource folder has. Node takes such a path
/// for a different file than the module it loads, so the server wouldn't see it was started as a script.
fn plain(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy().into_owned();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    match s.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => p,
    }
}

pub fn enterprise_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(d) = std::env::var("MAGIS_ENTERPRISE_DIR") {
        return Some(PathBuf::from(d));
    }
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("enterprise");
    if cfg!(debug_assertions) && source.join("server").join("server.mjs").exists() {
        return Some(source);
    }
    let res = plain(app.path().resource_dir().ok()?).join("enterprise");
    res.join("server").join("server.mjs").exists().then_some(res)
}

fn dist_dir(app: &AppHandle, dir: &PathBuf) -> PathBuf {
    if dir.join("dist").join("index.html").exists() {
        return dir.join("dist");
    }
    app.path().resource_dir().map(|r| plain(r).join("site-app")).unwrap_or_else(|_| dir.join("dist"))
}

/// Its own taskbar button and icon: Windows groups windows by this id, and the Enterprise shortcuts carry it too.
pub const APP_ID: &str = "com.magis.enterprise";

#[cfg(windows)]
pub fn set_app_id() {
    #[link(name = "shell32")]
    extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(id: *const u16) -> i32;
    }
    let w: Vec<u16> = APP_ID.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        SetCurrentProcessExplicitAppUserModelID(w.as_ptr());
    }
}

#[cfg(not(windows))]
pub fn set_app_id() {}

fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("MAGIS_ENTERPRISE_DATA") {
        return PathBuf::from(d);
    }
    if let Ok(c) = std::env::var("MAGIS_CONFIG") {
        return PathBuf::from(c).join("enterprise");
    }
    let home = PathBuf::from(std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_else(|_| ".".into()));
    // an earlier version (called GIS Pro) kept its settings and portal in ~/.gispro: keep using them
    let (new, old) = (home.join(".magis"), home.join(".gispro"));
    (if old.is_dir() && !new.exists() { old } else { new }).join("enterprise")
}

/// Is a Magis Enterprise portal answering on this port?
pub fn alive(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_millis(800)));
    if s.write_all(b"GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut buf = String::new();
    let _ = s.read_to_string(&mut buf);
    buf.contains("Magis Enterprise")
}

fn quiet(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn node_command(engine_dir: &PathBuf) -> (Command, &'static str) {
    if let Ok(n) = std::env::var("MAGIS_NODE") {
        return (Command::new(n), "node");
    }
    let mut probe = Command::new("node");
    probe.arg("--version").stdout(Stdio::null()).stderr(Stdio::null());
    quiet(&mut probe);
    if probe.status().map(|s| s.success()).unwrap_or(false) {
        return (Command::new("node"), "node");
    }
    let mut c = Command::new("pixi");
    c.arg("run").arg("--manifest-path").arg(engine_dir.join("pixi.toml")).args(["-e", "enterprise", "node"]);
    (c, "pixi")
}

/// Start the portal unless one is already running.
pub fn start(app: &AppHandle, engine_dir: PathBuf) -> Result<(), String> {
    let portal = app.state::<Arc<Portal>>().inner().clone();
    if alive(PORT) {
        *portal.state.lock().unwrap() = "running".into();
        return Ok(());
    }
    let dir = enterprise_dir(app).ok_or("Magis Enterprise isn't installed on this computer. Run Magis setup again and tick Magis Enterprise.")?;
    let data = data_dir();
    let _ = std::fs::create_dir_all(&data);
    let (mut cmd, via) = node_command(&engine_dir);
    cmd.arg(dir.join("server").join("server.mjs"))
        .args(["--port", &PORT.to_string(), "--host", "127.0.0.1"])
        .arg("--data").arg(&data)
        .arg("--dist").arg(dist_dir(app, &dir))
        .current_dir(&dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    quiet(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| {
        if via == "pixi" { format!("Magis Enterprise needs Node.js. Install Node.js (https://nodejs.org) or pixi (https://pixi.sh). ({e})") }
        else { format!("Could not start Magis Enterprise: {e}") }
    })?;
    for out in [child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>)].into_iter().flatten() {
        let log = portal.log.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let mut l = log.lock().unwrap();
                l.push(line);
                let n = l.len();
                if n > 200 { l.drain(0..n - 200); }
            }
        });
    }
    *portal.child.lock().unwrap() = Some(child);
    *portal.state.lock().unwrap() = if via == "pixi" { "installing".into() } else { "starting".into() };
    Ok(())
}

/// For the Enterprise window's loading page: is the portal up yet, or did it stop?
#[tauri::command]
pub fn enterprise_status(portal: State<'_, Arc<Portal>>) -> Value {
    let mut exited = None;
    if let Some(c) = portal.child.lock().unwrap().as_mut() {
        if let Ok(Some(s)) = c.try_wait() {
            exited = Some(s.code().unwrap_or(-1));
        }
    }
    let up = alive(PORT);
    if up {
        *portal.state.lock().unwrap() = "running".into();
    }
    let log = portal.log.lock().unwrap();
    json!({
        "state": if up { "running".to_string() } else if exited.is_some() { "stopped".into() } else { portal.state.lock().unwrap().clone() },
        "url": format!("http://127.0.0.1:{PORT}/"),
        "exit_code": exited,
        "log": log.iter().rev().take(12).rev().cloned().collect::<Vec<_>>(),
        "data": data_dir(),
    })
}

/// For the desktop's Profile menu: is Magis Enterprise installed here, and is it running?
#[tauri::command]
pub fn local_enterprise(app: AppHandle) -> Value {
    json!({ "installed": enterprise_dir(&app).is_some(), "running": alive(PORT), "url": format!("http://127.0.0.1:{PORT}/") })
}

/// Opens the "Magis Enterprise" window, the same as its shortcut.
#[tauri::command]
pub fn open_local_enterprise() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Command::new(exe).arg("--enterprise").spawn().map(|_| ()).map_err(|e| format!("Could not open Magis Enterprise: {e}"))
}

/// "Try again" on the loading page.
#[tauri::command]
pub fn enterprise_restart(app: AppHandle) -> Result<(), String> {
    if let Some(p) = app.try_state::<Arc<Portal>>() {
        p.stop();
        p.log.lock().unwrap().clear();
    }
    start(&app, crate::engine_dir(&app))
}
