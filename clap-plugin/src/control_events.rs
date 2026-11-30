//! Mixer control event types — matches ControlEvent in mcp-server/src/types/audio.ts

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ControlKind {
    GainChange,
    EqChange,
    PhantomPower,
    Compressor,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlEvent {
    pub timestamp_ms: u64,
    pub kind: ControlKind,
    /// 1 or 2
    pub channel: u8,
    /// Normalized 0.0–1.0
    pub value: f32,
}

impl ControlEvent {
    pub fn gain(channel: u8, value: f32) -> Self {
        Self {
            timestamp_ms: timestamp_ms_now(),
            kind: ControlKind::GainChange,
            channel,
            value: value.clamp(0.0, 1.0),
        }
    }

    pub fn eq_change(channel: u8, value: f32) -> Self {
        Self {
            timestamp_ms: timestamp_ms_now(),
            kind: ControlKind::EqChange,
            channel,
            value: value.clamp(0.0, 1.0),
        }
    }
}

fn timestamp_ms_now() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
