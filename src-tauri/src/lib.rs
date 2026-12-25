use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::PathBuf, sync::{atomic::{AtomicU64, Ordering}, Mutex}, time::{Duration, Instant}};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct Downloads(Mutex<HashMap<String, DownloadTask>>);

struct SpeedLimit {
    bytes_per_second: AtomicU64,
    next_slot: tokio::sync::Mutex<tokio::time::Instant>,
}

impl Default for SpeedLimit {
    fn default() -> Self {
        let limit = download_state_path().ok()
            .and_then(|path| std::fs::read_to_string(path.with_file_name("download-speed-limit")).ok())
            .and_then(|value| value.trim().parse::<u64>().ok())
            .unwrap_or(0);
        Self { bytes_per_second: AtomicU64::new(clamp_speed_limit(limit)), next_slot: tokio::sync::Mutex::new(tokio::time::Instant::now()) }
    }
}

impl SpeedLimit {
    async fn slot_for(&self, bytes: u64) -> Option<tokio::time::Instant> {
        let rate = self.bytes_per_second.load(Ordering::Relaxed);
        if rate == 0 { return None; }
        let mut next = self.next_slot.lock().await;
        let now = tokio::time::Instant::now();
        let begin = (*next).max(now);
        let duration = Duration::from_secs_f64(bytes as f64 / rate as f64);
        let finish = begin + duration;
        *next = finish;
        Some(finish)
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct SavedDownload { id: String, url: String, filename: String, path: PathBuf }

#[derive(Clone, Serialize)]
struct RestoredDownload { id: String, url: String, filename: String, received: u64, path: String }

struct ExtensionBridge { token: String }

#[derive(Deserialize)]
struct ExtensionRequest { url: String }

#[derive(Clone, Serialize)]
struct ExtensionDownload { id: String, url: String, filename: String, path: String }

struct DownloadTask {
    token: CancellationToken,
    url: String,
    filename: String,
    path: PathBuf,
    paused: bool,
}

#[derive(Clone, Serialize)]
struct Progress {
    id: String,
    filename: String,
    received: u64,
    total: Option<u64>,
    status: &'static str,
    error: Option<String>,
}

enum DownloadOutcome {
    Complete,
    Paused,
}

fn emit(app: &AppHandle, event: Progress) {
    let _ = app.emit("download-progress", event);
}

fn filename_from_url(url: &url::Url) -> String {
    let raw = url.path_segments().and_then(|mut segments| segments.next_back()).unwrap_or("");
    let decoded = urlencoding::decode(raw).unwrap_or_else(|_| raw.into());
    let name: String = decoded.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '\"' | '<' | '>' | '|')).collect();
    let name = name.trim_matches('.').trim();
    if name.is_empty() { "download".to_string() } else { name.chars().take(180).collect() }
}

fn download_state_path() -> Result<PathBuf, String> {
    let mut path = dirs::config_dir().ok_or("Could not locate the app configuration folder")?;
    path.push("SwiftLoad");
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    path.push("downloads.json");
    Ok(path)
}

fn persist_downloads(state: &Downloads) -> Result<(), String> {
    let entries: Vec<SavedDownload> = state.0.lock().map_err(|_| "Download manager unavailable")?.iter().map(|(id, task)| SavedDownload { id: id.clone(), url: task.url.clone(), filename: task.filename.clone(), path: task.path.clone() }).collect();
    let bytes = serde_json::to_vec_pretty(&entries).map_err(|e| e.to_string())?;
    let path = download_state_path()?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(temporary, path).map_err(|e| e.to_string())
}

#[tauri::command]
fn restore_downloads(state: State<'_, Downloads>) -> Result<Vec<RestoredDownload>, String> {
    let path = download_state_path()?;
    let entries: Vec<SavedDownload> = match std::fs::read(path) { Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(), Err(_) => Vec::new() };
    let mut tasks = state.0.lock().map_err(|_| "Download manager unavailable")?;
    let mut restored = Vec::new();
    for item in entries {
        // Keep queue entries even when their partial file was removed; resume_download
        // will safely restart them from byte zero instead of leaving stale UI history.
        let received = std::fs::metadata(&item.path).map(|metadata| metadata.len()).unwrap_or(0);
        let saved_path = item.path.to_string_lossy().to_string();
        tasks.insert(item.id.clone(), DownloadTask { token: CancellationToken::new(), url: item.url.clone(), filename: item.filename.clone(), path: item.path, paused: true });
        restored.push(RestoredDownload { id: item.id, url: item.url, filename: item.filename, received, path: saved_path });
    }
    Ok(restored)
}

fn clamp_speed_limit(limit_bytes_per_sec: u64) -> u64 { limit_bytes_per_sec.min(10 * 1024 * 1024) }

#[tauri::command]
fn get_speed_limit(settings: State<'_, SpeedLimit>) -> u64 {
    settings.bytes_per_second.load(Ordering::Relaxed)
}

#[tauri::command]
fn set_speed_limit(settings: State<'_, SpeedLimit>, limit_bytes_per_sec: u64) -> Result<(), String> {
    let limit = clamp_speed_limit(limit_bytes_per_sec);
    let path = download_state_path()?.with_file_name("download-speed-limit");
    std::fs::write(path, limit.to_string()).map_err(|error| error.to_string())?;
    settings.bytes_per_second.store(limit, Ordering::Relaxed);
    if let Ok(mut next) = settings.next_slot.try_lock() { *next = tokio::time::Instant::now(); }
    Ok(())
}

fn configured_download_dir() -> Result<PathBuf, String> {
    let config = download_state_path()?.parent().ok_or("Could not locate app settings")?.to_path_buf();
    let saved = config.join("download-folder.txt");
    if let Ok(value) = std::fs::read_to_string(saved) {
        let path = PathBuf::from(value.trim());
        if path.is_dir() { return Ok(path); }
    }
    dirs::download_dir().or_else(|| dirs::home_dir().map(|p| p.join("Downloads"))).ok_or_else(|| "Could not locate the Downloads folder".to_string())
}

#[tauri::command]
fn get_download_folder() -> Result<String, String> {
    configured_download_dir().map(|path| path.to_string_lossy().to_string())
}

#[tauri::command]
fn set_download_folder(path: String) -> Result<String, String> {
    let folder = PathBuf::from(path.trim());
    if !folder.is_absolute() || !folder.is_dir() { return Err("Select an existing folder".into()); }
    let config = download_state_path()?.parent().ok_or("Could not locate app settings")?.to_path_buf();
    std::fs::write(config.join("download-folder.txt"), folder.to_string_lossy().as_bytes()).map_err(|error| error.to_string())?;
    Ok(folder.to_string_lossy().to_string())
}

#[tauri::command]
async fn start_download(app: AppHandle, state: State<'_, Downloads>, id: String, url: String) -> Result<String, String> {
    let parsed = url::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") { return Err("Only HTTP and HTTPS links are supported".into()); }
    let filename = filename_from_url(&parsed);
    let root = configured_download_dir()?;
    let path = unique_path(root, &filename);
    let token = CancellationToken::new();
    {
        let mut tasks = state.0.lock().map_err(|_| "Download manager unavailable")?;
        if tasks.contains_key(&id) { return Err("Duplicate download identifier".into()); }
        tasks.insert(id.clone(), DownloadTask { token: token.clone(), url: parsed.to_string(), filename: filename.clone(), path: path.clone(), paused: false });
    }
    persist_downloads(&state)?;
    let saved_path = path.to_string_lossy().to_string();
    let (started_sender, started_receiver) = oneshot::channel();
    launch_download(app, id.clone(), parsed.to_string(), filename, path, token, 0, Some(started_sender));
    match tokio::time::timeout(Duration::from_secs(30), started_receiver).await {
        Ok(Ok(Ok(()))) => Ok(saved_path),
        Ok(Ok(Err(error))) => Err(error),
        Ok(Err(_)) => Err("Download failed before the server accepted it".into()),
        Err(_) => {
            if let Ok(mut tasks) = state.0.lock() {
                if let Some(task) = tasks.remove(&id) { task.token.cancel(); }
            }
            let _ = persist_downloads(&state);
            Err("The server took too long to start the download".into())
        }
    }
}

#[tauri::command]
fn pause_download(app: AppHandle, state: State<'_, Downloads>, id: String) -> Result<(), String> {
    let mut tasks = state.0.lock().map_err(|_| "Download manager unavailable")?;
    let task = tasks.get_mut(&id).ok_or("Download is no longer active")?;
    if task.paused { return Ok(()); }
    task.paused = true;
    task.token.cancel();
    drop(tasks);
    persist_downloads(&state)?;
    let _ = app;
    Ok(())
}

#[tauri::command]
fn resume_download(app: AppHandle, state: State<'_, Downloads>, id: String) -> Result<(), String> {
    let (url, filename, path, token, offset) = {
        let mut tasks = state.0.lock().map_err(|_| "Download manager unavailable")?;
        let task = tasks.get_mut(&id).ok_or("Download is no longer in the queue")?;
        if !task.paused { return Err("Download is not paused".into()); }
        let offset = std::fs::metadata(&task.path).map(|m| m.len()).unwrap_or(0);
        let token = CancellationToken::new();
        task.token = token.clone();
        task.paused = false;
        (task.url.clone(), task.filename.clone(), task.path.clone(), token, offset)
    };
    let _ = persist_downloads(&state);
    launch_download(app, id, url, filename, path, token, offset, None);
    Ok(())
}

#[tauri::command]
fn cancel_download(state: State<'_, Downloads>, id: String) -> Result<(), String> {
    let task = state.0.lock().map_err(|_| "Download manager unavailable")?.remove(&id).ok_or("Download is no longer active")?;
    task.token.cancel();
    if task.paused { let _ = std::fs::remove_file(task.path); }
    persist_downloads(&state)?;
    Ok(())
}

fn launch_download(app: AppHandle, id: String, url: String, filename: String, path: PathBuf, token: CancellationToken, offset: u64, started: Option<oneshot::Sender<Result<(), String>>>) {
    tauri::async_runtime::spawn(async move {
        let outcome = perform_download(&app, &id, &filename, &url, &path, &token, offset, started).await;
        match outcome {
            Ok(DownloadOutcome::Complete) => {
                if let Ok(mut tasks) = app.state::<Downloads>().0.lock() { tasks.remove(&id); }
                let _ = persist_downloads(&app.state::<Downloads>());
            }
            Ok(DownloadOutcome::Paused) => {
                let received = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(offset);
                emit(&app, Progress { id, filename, received, total: None, status: "paused", error: None });
            }
            Err(error) => {
                if let Ok(mut tasks) = app.state::<Downloads>().0.lock() { tasks.remove(&id); }
                let _ = persist_downloads(&app.state::<Downloads>());
                let status = if error == "Download cancelled" { "cancelled" } else { "error" };
                emit(&app, Progress { id, filename, received: 0, total: None, status, error: if status == "error" { Some(error) } else { None } });
            }
        }
    });
}

fn is_paused(app: &AppHandle, id: &str) -> bool {
    app.state::<Downloads>().0.lock().ok().and_then(|tasks| tasks.get(id).map(|task| task.paused)).unwrap_or(false)
}

async fn perform_download(app: &AppHandle, id: &str, filename: &str, url: &str, path: &PathBuf, cancel: &CancellationToken, mut offset: u64, mut started: Option<oneshot::Sender<Result<(), String>>>) -> Result<DownloadOutcome, String> {
    let client = reqwest::Client::builder().user_agent(concat!("SwiftLoad/", env!("CARGO_PKG_VERSION"))).build().map_err(|e| e.to_string())?;
    let mut request = client.get(url);
    if offset > 0 { request = request.header(reqwest::header::RANGE, format!("bytes={offset}-")); }
    let mut response = tokio::select! {
        _ = cancel.cancelled() => return if is_paused(app, id) { Ok(DownloadOutcome::Paused) } else { Err("Download cancelled".into()) },
        result = request.send() => match result {
            Ok(response) => response,
            Err(error) => {
                let message = error.to_string();
                if let Some(sender) = started.take() { let _ = sender.send(Err(message.clone())); }
                return Err(message);
            }
        },
    };
    let append = offset > 0 && response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if offset > 0 && !append {
        offset = 0;
        response = tokio::select! {
            _ = cancel.cancelled() => return if is_paused(app, id) { Ok(DownloadOutcome::Paused) } else { Err("Download cancelled".into()) },
            result = client.get(url).send() => match result {
                Ok(response) => response,
                Err(error) => {
                    let message = error.to_string();
                    if let Some(sender) = started.take() { let _ = sender.send(Err(message.clone())); }
                    return Err(message);
                }
            },
        };
    }
    if !response.status().is_success() {
        let error = format!("Server returned HTTP {}", response.status());
        if let Some(sender) = started.take() { let _ = sender.send(Err(error.clone())); }
        return Err(error);
    }
    let total = response.content_length().map(|length| length + offset);
    let mut stream = response.bytes_stream();
    let mut options = tokio::fs::OpenOptions::new();
    options.create(true).write(true);
    if append { options.append(true); } else { options.truncate(true); }
    let mut file = match options.open(path).await {
        Ok(file) => file,
        Err(error) => {
            let message = error.to_string();
            if let Some(sender) = started.take() { let _ = sender.send(Err(message.clone())); }
            return Err(message);
        }
    };
    if let Some(sender) = started.take() { let _ = sender.send(Ok(())); }
    let mut received = offset;
    emit(app, Progress { id: id.into(), filename: filename.into(), received, total, status: "downloading", error: None });
    let mut last_progress_emit = Instant::now();
    loop {
        let next = tokio::select! {
            _ = cancel.cancelled() => {
                drop(file);
                if is_paused(app, id) { return Ok(DownloadOutcome::Paused); }
                let _ = tokio::fs::remove_file(path).await;
                return Err("Download cancelled".into());
            },
            chunk = stream.next() => chunk,
        };
        match next {
            Some(Ok(bytes)) => {
                if let Err(e) = tokio::io::AsyncWriteExt::write_all(&mut file, &bytes).await { drop(file); let _ = tokio::fs::remove_file(path).await; return Err(e.to_string()); }
                received += bytes.len() as u64;
                if let Some(slot) = app.state::<SpeedLimit>().slot_for(bytes.len() as u64).await {
                    tokio::select! {
                        _ = tokio::time::sleep_until(slot) => {},
                        _ = cancel.cancelled() => {
                            drop(file);
                            if is_paused(app, id) { return Ok(DownloadOutcome::Paused); }
                            let _ = tokio::fs::remove_file(path).await;
                            return Err("Download cancelled".into());
                        }
                    }
                }
                // Throttle UI IPC events so rendering never sits on the transfer hot path.
                // Bytes are still written immediately; this only limits progress notifications.
                if last_progress_emit.elapsed() >= Duration::from_millis(160) {
                    emit(app, Progress { id: id.into(), filename: filename.into(), received, total, status: "downloading", error: None });
                    last_progress_emit = Instant::now();
                }
            }
            Some(Err(e)) => { drop(file); let _ = tokio::fs::remove_file(path).await; return Err(e.to_string()); }
            None => break,
        }
    }
    tokio::io::AsyncWriteExt::flush(&mut file).await.map_err(|e| e.to_string())?;
    emit(app, Progress { id: id.into(), filename: filename.into(), received, total, status: "complete", error: None });
    Ok(DownloadOutcome::Complete)
}

fn unique_path(root: PathBuf, filename: &str) -> PathBuf {
    let direct = root.join(filename);
    if !direct.exists() { return direct; }
    let path = PathBuf::from(filename);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("download");
    let ext = path.extension().and_then(|s| s.to_str());
    for n in 1..u32::MAX {
        let candidate = match ext { Some(ext) => root.join(format!("{stem} ({n}).{ext}")), None => root.join(format!("{stem} ({n})")) };
        if !candidate.exists() { return candidate; }
    }
    root.join(format!("{filename}-{}", uuid::Uuid::new_v4()))
}

#[tauri::command]
fn extension_token(state: State<'_, ExtensionBridge>) -> String { state.token.clone() }

fn load_extension_token(app: &tauri::App) -> Result<String, String> {
    let mut path = dirs::config_dir().ok_or("Could not locate the app configuration folder")?;
    path.push("SwiftLoad");
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    path.push("chrome-extension-token");
    if let Ok(token) = std::fs::read_to_string(&path) {
        let token = token.trim();
        if !token.is_empty() { return Ok(token.to_string()); }
    }
    let token = uuid::Uuid::new_v4().to_string();
    std::fs::write(path, &token).map_err(|e| e.to_string())?;
    let _ = app;
    Ok(token)
}

async fn extension_bridge(app: AppHandle, token: String) {
    let listener = match TcpListener::bind(("127.0.0.1", 43129)).await {
        Ok(listener) => listener,
        Err(error) => { eprintln!("SwiftLoad Chrome bridge unavailable: {error}"); return; }
    };
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let app = app.clone();
                let token = token.clone();
                tauri::async_runtime::spawn(async move { handle_extension_request(stream, app, token).await; });
            }
            Err(error) => eprintln!("SwiftLoad Chrome bridge accept failed: {error}"),
        }
    }
}

async fn handle_extension_request(mut stream: TcpStream, app: AppHandle, token: String) {
    let mut request = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let header_end;
    loop {
        let count = match stream.read(&mut chunk).await { Ok(0) | Err(_) => return, Ok(n) => n };
        request.extend_from_slice(&chunk[..count]);
        if request.len() > 16384 { return; }
        if let Some(position) = request.windows(4).position(|part| part == b"\r\n\r\n") { header_end = position + 4; break; }
    }
    let header = String::from_utf8_lossy(&request[..header_end]);
    let mut lines = header.split("\r\n");
    let first = lines.next().unwrap_or("");
    let mut first_parts = first.split_whitespace();
    let method = first_parts.next().unwrap_or("");
    let path = first_parts.next().unwrap_or("");
    let headers: HashMap<String, String> = lines.filter_map(|line| line.split_once(':')).map(|(key, value)| (key.trim().to_ascii_lowercase(), value.trim().to_string())).collect();
    let origin = headers.get("origin").cloned().unwrap_or_default();
    let allowed_origin = origin.starts_with("chrome-extension://") && !origin.contains('\r') && !origin.contains('\n');
    let authorized = headers.get("authorization").map(|value| value == &format!("Bearer {token}")).unwrap_or(false);
    let mut status = "200 OK";
    let mut body = String::from("{\"ok\":true}");
    if !allowed_origin { status = "403 Forbidden"; body = String::from("{\"error\":\"Extension origin required\"}"); }
    else if method == "OPTIONS" {
        let response = format!("HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Authorization, Content-Type\r\nAccess-Control-Max-Age: 600\r\nVary: Origin\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        let _ = stream.write_all(response.as_bytes()).await;
        return;
    } else if !authorized { status = "401 Unauthorized"; body = String::from("{\"error\":\"Invalid extension token\"}"); }
    else if method == "POST" && path == "/enqueue" {
        let content_length = headers.get("content-length").and_then(|value| value.parse::<usize>().ok()).unwrap_or(0);
        if content_length > 8192 { status = "413 Payload Too Large"; body = String::from("{\"error\":\"Request too large\"}"); }
        else {
            while request.len() - header_end < content_length {
                let count = match stream.read(&mut chunk).await { Ok(0) | Err(_) => break, Ok(n) => n };
                request.extend_from_slice(&chunk[..count]);
                if request.len() > header_end + 8192 { break; }
            }
            let parsed = request.get(header_end..header_end.saturating_add(content_length)).and_then(|body| serde_json::from_slice::<ExtensionRequest>(body).ok());
            match parsed {
                Some(payload) => {
                    let id = uuid::Uuid::new_v4().to_string();
                    match start_download(app.clone(), app.state::<Downloads>(), id.clone(), payload.url.clone()).await {
                        Ok(saved_path) => { let filename = PathBuf::from(&saved_path).file_name().and_then(|name| name.to_str()).unwrap_or("download").to_string(); let _ = app.emit("extension-download", ExtensionDownload { id, url: payload.url, filename, path: saved_path }); status = "202 Accepted"; body = String::from("{\"ok\":true}"); }
                        Err(error) => { status = "400 Bad Request"; body = serde_json::json!({"error":error}).to_string(); }
                    }
                }
                None => { status = "400 Bad Request"; body = String::from("{\"error\":\"Invalid JSON body\"}"); }
            }
        }
    } else if method != "GET" || path != "/health" { status = "404 Not Found"; body = String::from("{\"error\":\"Not found\"}"); }
    let response = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: {origin}\r\nVary: Origin\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let _ = stream.write_all(response.as_bytes()).await;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Downloads::default())
        .manage(SpeedLimit::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let token = load_extension_token(app).map_err(std::io::Error::other)?;
            app.manage(ExtensionBridge { token: token.clone() });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(extension_bridge(handle, token));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![start_download, pause_download, resume_download, cancel_download, restore_downloads, get_download_folder, set_download_folder, get_speed_limit, set_speed_limit, extension_token])
        .run(tauri::generate_context!())
        .expect("error while running SwiftLoad");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speed_limit_accepts_unlimited_and_caps_at_ten_megabytes_per_second() {
        assert_eq!(clamp_speed_limit(0), 0);
        assert_eq!(clamp_speed_limit(512 * 1024), 512 * 1024);
        assert_eq!(clamp_speed_limit(u64::MAX), 10 * 1024 * 1024);
    }

    #[test]
    fn filename_is_sanitized_and_falls_back_when_empty() {
        let url = url::Url::parse("https://example.test/files/a%2Fb%3Aname.zip").unwrap();
        assert_eq!(filename_from_url(&url), "abname.zip");
        let empty = url::Url::parse("https://example.test/").unwrap();
        assert_eq!(filename_from_url(&empty), "download");
    }

    #[test]
    fn unique_path_does_not_overwrite_existing_files() {
        let root = std::env::temp_dir().join(format!("swiftload-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("file.txt"), b"existing").unwrap();
        assert_eq!(unique_path(root.clone(), "file.txt"), root.join("file (1).txt"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
