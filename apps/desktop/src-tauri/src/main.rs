#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::atomic::{AtomicU64, Ordering},
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, Mutex as AsyncMutex},
};

struct Service {
    input: AsyncMutex<ChildStdin>,
    child: Mutex<Child>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    sequence: AtomicU64,
}

#[tauri::command]
async fn invoke_service(
    state: tauri::State<'_, Service>,
    channel: String,
    args: Value,
) -> Result<Value, String> {
    let id = state.sequence.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = oneshot::channel();
    state.pending.lock().unwrap().insert(id, sender);
    let message = format!("{}\n", json!({"id": id, "channel": channel, "args": args}));
    if let Err(error) = state.input.lock().await.write_all(message.as_bytes()).await {
        state.pending.lock().unwrap().remove(&id);
        return Err(error.to_string());
    }
    receiver.await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn pick_path(
    directory: bool,
    title: Option<String>,
    default_path: Option<String>,
    filters: Option<Value>,
) -> Option<String> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    if let Some(path) = default_path {
        dialog = dialog.set_directory(path);
    }
    if let Some(filters) = filters.and_then(|v| v.as_array().cloned()) {
        for filter in filters {
            if let (Some(name), Some(extensions)) =
                (filter["name"].as_str(), filter["extensions"].as_array())
            {
                let extensions: Vec<&str> = extensions.iter().filter_map(Value::as_str).collect();
                dialog = dialog.add_filter(name, &extensions);
            }
        }
    }
    let result: Option<PathBuf> = if directory {
        dialog.pick_folder()
    } else {
        dialog.pick_file()
    };
    result.map(|p| p.to_string_lossy().into_owned())
}

fn bundled_framework(
    service: &std::path::Path,
    data: &std::path::Path,
) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let digest = std::fs::read_to_string(service.join("framework.sha256"))?;
    let destination = data.join("framework-cache").join(digest.trim());
    let framework = destination.join("framework");
    if destination.join(".complete").is_file() {
        return Ok(framework);
    }
    std::fs::create_dir_all(&destination)?;
    let archive = std::fs::File::open(service.join("framework.tar.gz"))?;
    let mut unpack = tar::Archive::new(flate2::read::GzDecoder::new(archive));
    unpack.unpack(&destination)?;
    std::fs::write(destination.join(".complete"), &digest)?;
    Ok(framework)
}

fn main() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let resources = app.path().resource_dir()?;
            let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .to_path_buf();
            let service_dir = if cfg!(debug_assertions) {
                dev_root.join("src-tauri/resources")
            } else {
                resources.join("service")
            };
            let framework = if cfg!(debug_assertions) {
                dev_root.join("resources/framework")
            } else {
                bundled_framework(&service_dir, &app.path().app_data_dir()?)?
            };
            let node = service_dir.join(if cfg!(windows) { "node.exe" } else { "node" });
            let user_data = app.path().app_data_dir()?;
            let mut child = tauri::async_runtime::block_on(async {
                let mut cmd = Command::new(node);
                cmd.arg(service_dir.join("service.cjs"))
                    .env("HAOTS_DESKTOP_ROOT", framework.parent().unwrap())
                    .env("HAOTS_USER_DATA", user_data)
                    .env("HAOTS_FRAMEWORK_ROOT", &framework)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::inherit())
                    .kill_on_drop(true);
                #[cfg(windows)]
                cmd.creation_flags(0x08000000);
                cmd.spawn()
            })?;
            let input = child.stdin.take().unwrap();
            let output = child.stdout.take().unwrap();
            let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>> =
                Arc::new(Mutex::new(HashMap::new()));
            let requests = pending.clone();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut lines = BufReader::new(output).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let Ok(message) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    if let Some(event) = message["event"].as_str() {
                        let _ = handle.emit(event, &message["payload"]);
                    } else if let Some(id) = message["id"].as_u64() {
                        if let Some(sender) = requests.lock().unwrap().remove(&id) {
                            let result = match message["error"].as_str() {
                                Some(error) => Err(error.to_owned()),
                                None => Ok(message["result"].clone()),
                            };
                            let _ = sender.send(result);
                        }
                    }
                }
                requests.lock().unwrap().clear();
            });
            app.manage(Service {
                input: AsyncMutex::new(input),
                child: Mutex::new(child),
                pending,
                sequence: AtomicU64::new(1),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![invoke_service, pick_path])
        .build(tauri::generate_context!())
        .expect("启动 Studio 失败");
    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(service) = handle.try_state::<Service>() {
                let _ = service.child.lock().unwrap().start_kill();
            }
        }
    });
}
