//! Audio data types shared between the IPC layer and the UI.
//! Every field has a serde default so older/newer servers never break parsing.

#[derive(Debug, Clone, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VisualizerFrame {
    pub timestamp_ms: u64,
    pub rms_db: f32,
    pub band_energy_low: f32,
    pub band_energy_mid: f32,
    pub band_energy_high: f32,
    pub bpm_estimate: f32,
    pub dominant_pitch_hz: f32,
    pub job_status: String,
    pub job_id: Option<String>,
    pub job_message: Option<String>,
    pub waveform: Vec<f32>, // last ~100 ms, 512 points in [-1,1]
    pub mode: String,
    pub capture_connected: bool,
    pub capture_progress: f32,
}

#[derive(Debug, Clone, Default)]
pub struct VisualizerState {
    pub latest: VisualizerFrame,
    pub history_rms: Vec<f32>, // rolling RMS history
    pub waveform: Vec<f32>,
    pub connected: bool,
    pub artifacts: Vec<ArtifactSummary>,
    pub last_command: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ArtifactSummary {
    pub job_id: String,
    pub status: String,
    pub mp3_path: Option<String>,
    pub created_at: String,
    pub duration_seconds: Option<f32>,
    pub engine: Option<String>,
    pub bpm: Option<f32>,
    pub message: Option<String>,
    /// Local time, e.g. "Dec 04, 12:08 PM" (formatted by the server).
    pub created_label: Option<String>,
    pub loop_seconds: Option<f32>,
    pub loop_bars: Option<u32>,
    pub stem_original: Option<String>,
    pub stem_layer: Option<String>,
}

impl VisualizerState {
    pub fn update(&mut self, frame: VisualizerFrame) {
        self.history_rms.push(frame.rms_db);
        if self.history_rms.len() > 300 {
            self.history_rms.remove(0);
        }
        self.waveform = frame.waveform.clone();
        self.latest = frame;
        self.connected = true;
    }
}
