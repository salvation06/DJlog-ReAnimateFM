//! Audio data types shared between the IPC layer and the UI.

#[derive(Debug, Clone, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VisualizerFrame {
    pub timestamp_ms: u64,
    pub rms_db: f32,
    pub band_energy_low: f32,
    pub band_energy_mid: f32,
    pub band_energy_high: f32,
    pub bpm_estimate: f32,
    pub job_status: String,
    #[serde(default)]
    pub waveform: Vec<f32>, // last 512 normalized samples [-1,1]
}

#[derive(Debug, Clone, Default)]
pub struct VisualizerState {
    pub latest: VisualizerFrame,
    pub history_rms: Vec<f32>,      // rolling 5-second RMS history
    pub history_bpm: Vec<f32>,      // rolling BPM history
    pub waveform: Vec<f32>,
    pub connected: bool,
    pub artifacts: Vec<ArtifactSummary>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSummary {
    pub job_id: String,
    pub status: String,
    pub mp3_path: Option<String>,
    pub created_at: String,
    pub duration_seconds: Option<f32>,
}

impl VisualizerState {
    pub fn update(&mut self, frame: VisualizerFrame) {
        self.history_rms.push(frame.rms_db);
        self.history_bpm.push(frame.bpm_estimate);
        if self.history_rms.len() > 300 { self.history_rms.remove(0); }
        if self.history_bpm.len() > 300 { self.history_bpm.remove(0); }
        if !frame.waveform.is_empty() { self.waveform = frame.waveform.clone(); }
        self.latest = frame;
        self.connected = true;
    }
}
