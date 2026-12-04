//! IPC layer — polls the MCP server's local HTTP feed and sends control commands.

use crate::audio::{ArtifactSummary, VisualizerFrame, VisualizerState};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
pub enum Command {
    Start,
    Stop,
    /// Delete a finished track (MP3, sidecar, stems).
    Delete(String),
    /// Delete every failed job.
    ClearFailed,
}

pub struct VisualizerPoller {
    pub state: Arc<Mutex<VisualizerState>>,
    base_url: String,
    tx: Sender<Command>,
    rx: Mutex<Option<Receiver<Command>>>,
}

impl VisualizerPoller {
    pub fn new(base_url: &str) -> Self {
        let (tx, rx) = channel();
        Self {
            state: Arc::new(Mutex::new(VisualizerState::default())),
            base_url: base_url.trim_end_matches('/').to_string(),
            tx,
            rx: Mutex::new(Some(rx)),
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn send(&self, cmd: Command) {
        let _ = self.tx.send(cmd);
    }

    /// Spawn a background thread that polls /visualizer/latest every 100 ms
    /// (artifacts every ~1 s) and executes queued commands.
    pub fn start_polling(&self) {
        let state = self.state.clone();
        let base_url = self.base_url.clone();
        let rx = self.rx.lock().unwrap().take().expect("start_polling called twice");
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                let client = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(2))
                    .build()
                    .unwrap();
                let mut tick: u32 = 0;
                loop {
                    while let Ok(cmd) = rx.try_recv() {
                        let req = match &cmd {
                            Command::Start => client.post(format!("{base_url}/control/start")),
                            Command::Stop => client.post(format!("{base_url}/control/stop")),
                            Command::ClearFailed => client.post(format!("{base_url}/control/clear-failed")),
                            Command::Delete(id) => client.delete(format!("{base_url}/artifacts/{id}")),
                        };
                        let result = match req.header("X-ReAnimate", "1").send().await {
                            Ok(r) => {
                                let body = r.text().await.unwrap_or_default();
                                serde_json::from_str::<serde_json::Value>(&body)
                                    .ok()
                                    .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
                                    .unwrap_or_else(|| format!("{cmd:?} sent"))
                            }
                            Err(e) => format!("{cmd:?} failed: {e}"),
                        };
                        if let Ok(mut s) = state.lock() {
                            s.last_command = Some(result);
                        }
                        tick = 0; // refresh artifacts right away
                    }

                    match client.get(format!("{base_url}/visualizer/latest")).send().await {
                        Ok(resp) => {
                            if let Ok(frame) = resp.json::<VisualizerFrame>().await {
                                if let Ok(mut s) = state.lock() {
                                    s.update(frame);
                                }
                            }
                        }
                        Err(_) => {
                            if let Ok(mut s) = state.lock() {
                                s.connected = false;
                            }
                        }
                    }

                    if tick % 10 == 0 {
                        if let Ok(resp) = client.get(format!("{base_url}/visualizer/artifacts")).send().await {
                            if let Ok(artifacts) = resp.json::<Vec<ArtifactSummary>>().await {
                                if let Ok(mut s) = state.lock() {
                                    s.artifacts = artifacts;
                                }
                            }
                        }
                    }
                    tick = tick.wrapping_add(1);
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
            });
        });
    }
}
