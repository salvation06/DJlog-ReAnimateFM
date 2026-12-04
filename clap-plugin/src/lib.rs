//! ReAnimate FM — capture library + CLAP plugin entry point.
//!
//! Captures PCM audio (CLAP host callback, live device, or test signal) and
//! writes length-prefixed binary frames to a Windows named pipe.
//!
//! Architecture (real-time safety):
//!   audio callback → FrameAccumulator → lock-free SPSC ring buffer → pipe writer thread
//!
//! Wire protocol (8-byte header):
//!   [4 bytes] magic  = 0x52454E4D ("RENM")
//!   [1 byte]  type   = 0x00 (PCM) | 0x01 (Control JSON)
//!   [3 bytes] length = payload length in bytes (big-endian uint24)

#![allow(non_upper_case_globals)]

pub mod chunker;
pub mod clap_entry;
pub mod control_events;
pub mod mock_source;
pub mod pipe_writer;
pub mod ring_buffer;
pub mod xenyx_source;

pub use chunker::FrameAccumulator;
pub use control_events::{ControlEvent, ControlKind};
pub use mock_source::MockAudioSource;
pub use pipe_writer::{spawn_writer, PipeWriter};
pub use ring_buffer::{SpscConsumer, SpscProducer, SpscRingBuffer};
pub use xenyx_source::XenyxAudioSource;

/// Wire protocol constants — must match mcp-server/src/types/audio.ts
pub const PIPE_MAGIC: u32 = 0x52454E4D;
pub const PIPE_TYPE_PCM: u8 = 0x00;
pub const PIPE_TYPE_CONTROL: u8 = 0x01;
pub const PIPE_PATH: &str = r"\\.\pipe\reanimatefm";
/// Target sample rate of the stream (the reader assumes 48 kHz).
pub const SAMPLE_RATE: u32 = 48_000;
/// Stereo frames (L/R pairs) per PCM message.
pub const FRAME_PAIRS: usize = 512;
/// Interleaved i16 samples per PCM message (512 stereo pairs).
pub const FRAME_SAMPLES: usize = FRAME_PAIRS * 2;

/// One PCM message worth of audio: 512 interleaved stereo i16 pairs.
#[derive(Debug, Clone, Copy)]
pub struct PcmFrame {
    /// Stereo interleaved i16 samples: [L0, R0, L1, R1, ...]
    pub samples: [i16; FRAME_SAMPLES],
    /// Wall-clock UNIX milliseconds; stamped by the writer thread at send time.
    pub timestamp_ms: u64,
    pub sequence: u64,
}

impl Default for PcmFrame {
    fn default() -> Self {
        Self {
            samples: [0i16; FRAME_SAMPLES],
            timestamp_ms: 0,
            sequence: 0,
        }
    }
}

/// Wall-clock UNIX time in milliseconds.
pub fn unix_ms_now() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Convert a float sample in [-1, 1] to i16 (NaN maps to 0).
#[inline]
pub fn f32_to_i16(s: f32) -> i16 {
    (s.clamp(-1.0, 1.0) * 32767.0) as i16
}
