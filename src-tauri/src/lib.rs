use futures_util::StreamExt;
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct Downloads(Mutex<HashMap<String, CancellationToken>>);

#[derive(Clone, Serialize)]
struct Progress {
    id: String,
    filename: String,
    received: u64,
    total: Option<u64>,
    status: &'static str,
    error: Option<String>,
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

#[tauri::command]
async fn start_download(app: AppHandle, state: State<'_, Downloads>, id: String, url: String) -> Result<String, String> {
    let parsed = url::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") { return Err("Only HTTP and HTTPS links are supported".into()); }
    let filename = filename_from_url(&parsed);
    let root = dirs::download_dir().or_else(|| dirs::home_dir().map(|p| p.join("Downloads"))).ok_or("Could not locate the Downloads folder")?;
    let path = unique_path(root, &filename);
    let cancel = CancellationToken::new();
    {
        let mut tasks = state.0.lock().map_err(|_| "Download manager unavailable")?;
        if tasks.contains_key(&id) { return Err("Duplicate download identifier".into()); }
        tasks.insert(id.clone(), cancel.clone());
    }
    let app_handle = app.clone();
    let event_id = id.clone();
    let event_filename = filename.clone();
    tauri::async_runtime::spawn(async move {
        let outcome = perform_download(&app_handle, &event_id, &event_filename, &url, &path, &cancel).await;
        if let Ok(mut active) = app_handle.state::<Downloads>().0.lock() { active.remove(&event_id); }
        if let Err(error) = outcome {
            if error == "Download cancelled" {
                emit(&app_handle, Progress { id: event_id, filename: event_filename, received: 0, total: None, status: "cancelled", error: None });
            } else {
                emit(&app_handle, Progress { id: event_id, filename: event_filename, received: 0, total: None, status: "error", error: Some(error) });
            }
        }
    });
    Ok(filename)
}

async fn perform_download(app: &AppHandle, id: &str, filename: &str, url: &str, path: &PathBuf, cancel: &CancellationToken) -> Result<(), String> {
    let client = reqwest::Client::builder().user_agent(concat!("SwiftLoad/", env!("CARGO_PKG_VERSION"))).build().map_err(|e| e.to_string())?;
    let response = tokio::select! { _ = cancel.cancelled() => return Err("Download cancelled".into()), result = client.get(url).send() => result.map_err(|e| e.to_string())? };
    if !response.status().is_success() { return Err(format!("Server returned HTTP {}", response.status())); }
    let total = response.content_length();
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(path).await.map_err(|e| e.to_string())?;
    let mut received: u64 = 0;
    loop {
        let next = tokio::select! { _ = cancel.cancelled() => { drop(file); let _ = tokio::fs::remove_file(path).await; return Err("Download cancelled".into()); }, chunk = stream.next() => chunk };
        match next {
            Some(Ok(bytes)) => {
                if let Err(e) = tokio::io::AsyncWriteExt::write_all(&mut file, &bytes).await { drop(file); let _ = tokio::fs::remove_file(path).await; return Err(e.to_string()); }
                received += bytes.len() as u64;
                emit(app, Progress { id: id.into(), filename: filename.into(), received, total, status: "downloading", error: None });
            }
            Some(Err(e)) => { drop(file); let _ = tokio::fs::remove_file(path).await; return Err(e.to_string()); }
            None => break,
        }
    }
    tokio::io::AsyncWriteExt::flush(&mut file).await.map_err(|e| e.to_string())?;
    emit(app, Progress { id: id.into(), filename: filename.into(), received, total, status: "complete", error: None });
    Ok(())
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
fn cancel_download(state: State<'_, Downloads>, id: String) -> Result<(), String> {
    let tasks = state.0.lock().map_err(|_| "Download manager unavailable")?;
    match tasks.get(&id) { Some(token) => { token.cancel(); Ok(()) }, None => Err("Download is no longer active".into()) }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Downloads::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![start_download, cancel_download])
        .run(tauri::generate_context!())
        .expect("error while running SwiftLoad");
}

#[cfg(test)]
mod tests {
    use super::*;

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
