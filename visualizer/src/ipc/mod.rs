//! IPC layer — polls the MCP server HTTP endpoint for VisualizerFrame data.

use std::sync::{Arc, Mutex};
use crate::audio::{ArtifactSummary, VisualizerFrame, VisualizerState};

pub struct VisualizerPoller {
    pub state: Arc<Mutex<VisualizerState>>,
    base_url: String,
}

impl VisualizerPoller {
    pub fn new(base_url: &str) -> Self {
        Self {
            state: Arc::new(Mutex::new(VisualizerState::default())),
            base_url: base_url.to_string(),
        }
    }

    /// Spawn a background thread that polls /visualizer/latest every 100ms.
    pub fn start_polling(&self) {
        let state = self.state.clone();
        let base_url = self.base_url.clone();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                let client = reqwest::Client::new();
                loop {
                    // Poll visualizer frame
                    if let Ok(resp) = client
                        .get(format!("{base_url}/visualizer/latest"))
                        .timeout(std::time::Duration::from_secs(2))
                        .send()
                        .await
                    {
                        if let Ok(frame) = resp.json::<VisualizerFrame>().await {
                            if let Ok(mut s) = state.lock() {
                                s.update(frame);
                            }
                        }
                    } else {
                        // Server not reachable
                        if let Ok(mut s) = state.lock() {
                            s.connected = false;
                        }
                    }

                    // Poll artifact list
                    if let Ok(resp) = client
                        .get(format!("{base_url}/visualizer/artifacts"))
                        .timeout(std::time::Duration::from_secs(2))
                        .send()
                        .await
                    {
                        if let Ok(artifacts) = resp.json::<Vec<ArtifactSummary>>().await {
                            if let Ok(mut s) = state.lock() {
                                s.artifacts = artifacts;
                            }
                        }
                    }

                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
            });
        });
    }
}
