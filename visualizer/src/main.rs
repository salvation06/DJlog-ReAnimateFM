//! ReAnimate FM — Real-time Visualizer
//!
//! Renders a live audio dashboard using egui + wgpu:
//!   • VU meter (RMS dBFS)
//!   • 3-band EQ spectrum bars (Low / Mid / High)
//!   • BPM display
//!   • Waveform strip (last 512 samples)
//!   • Job status panel (queued / generating / ready)
//!   • MP3 artifact list
//!
//! Polls the MCP server's local HTTP feed (default http://127.0.0.1:3722,
//! override with REANIMATEFM_VIZ_URL): GET /visualizer/latest every 100 ms,
//! GET /visualizer/artifacts every second; Generate/Stop buttons POST to
//! /control/start and /control/stop.

mod audio;
mod ipc;
mod ui;

use eframe::egui;
use ui::ReAnimateApp;

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("ReAnimate FM — Live Visualizer")
            .with_inner_size([960.0, 640.0])
            .with_min_inner_size([800.0, 500.0]),
        renderer: eframe::Renderer::Wgpu,
        ..Default::default()
    };

    eframe::run_native(
        "ReAnimate FM",
        options,
        Box::new(|cc| Box::new(ReAnimateApp::new(cc))),
    )
}
