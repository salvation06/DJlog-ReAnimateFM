//! Mixer control event types — matches ControlEvent in mcp-server/src/types/audio.ts
//!
//! JSON shape: {"timestampMs":number,"kind":"GainChange"|"EqChange"|"PhantomPower"|"Compressor",
//!              "channel":1|2,"value":0..1}

use serde::{Deserialize, Serialize};

/// Serialized with its Rust (PascalCase) variant names, as the TS reader expects.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ControlKind {
    GainChange,
    EqChange,
    PhantomPower,
    Compressor,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlEvent {
    /// Wall-clock UNIX milliseconds.
    pub timestamp_ms: u64,
    pub kind: ControlKind,
    /// 1 or 2
    pub channel: u8,
    /// Normalized 0.0–1.0
    pub value: f32,
}

impl ControlEvent {
    pub fn new(kind: ControlKind, channel: u8, value: f32) -> Self {
        Self {
            timestamp_ms: crate::unix_ms_now(),
            kind,
            channel,
            value: value.clamp(0.0, 1.0),
        }
    }

    pub fn gain(channel: u8, value: f32) -> Self {
        Self::new(ControlKind::GainChange, channel, value)
    }

    pub fn eq_change(channel: u8, value: f32) -> Self {
        Self::new(ControlKind::EqChange, channel, value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_uses_pascal_kind_and_timestamp_ms() {
        let ev = ControlEvent::gain(1, 0.5);
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.contains("\"kind\":\"GainChange\""), "{json}");
        assert!(json.contains("\"timestampMs\":"), "{json}");
        assert!(json.contains("\"channel\":1"), "{json}");
        assert!(json.contains("\"value\":0.5"), "{json}");
        // Plausible ms timestamp (after 2020-01-01, before 2100).
        assert!(ev.timestamp_ms > 1_577_836_800_000 && ev.timestamp_ms < 4_102_444_800_000);
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["kind"], "GainChange");
        let ph = serde_json::to_string(&ControlEvent::new(ControlKind::PhantomPower, 2, 1.0)).unwrap();
        assert!(ph.contains("\"kind\":\"PhantomPower\""));
    }
}
