//! ReAnimate FM — CLAP Plugin Entry Point
//!
//! Captures PCM audio from the transit DAW ASIO callback and writes
//! length-prefixed binary frames to a Windows named pipe.
//!
//! Architecture (Skeptic P0 fix — ASIO real-time safety):
//!   ASIO callback → lock-free SPSC ring buffer → pipe writer thread
//!
//! Wire protocol (8-byte header):
//!   [4 bytes] magic  = 0x52454E4D ("RENM")
//!   [1 byte]  type   = 0x00 (PCM) | 0x01 (Control JSON)
//!   [3 bytes] length = payload length in bytes (big-endian uint24)

pub mod audio_source;
pub mod control_events;
pub mod mock_source;
pub mod pipe_writer;
pub mod ring_buffer;
pub mod xenyx_source;

pub use audio_source::AudioSource;
pub use control_events::{ControlEvent, ControlKind};
pub use mock_source::MockAudioSource;
pub use pipe_writer::PipeWriter;
pub use ring_buffer::SpscRingBuffer;
pub use xenyx_source::XenyxAudioSource;

/// Wire protocol constants — must match mcp-server/src/types/audio.ts
pub const PIPE_MAGIC: u32 = 0x52454E4D;
pub const PIPE_TYPE_PCM: u8 = 0x00;
pub const PIPE_TYPE_CONTROL: u8 = 0x01;
pub const PIPE_PATH: &str = r"\\.\pipe\reanimatefm";
pub const FRAME_SAMPLES: usize = 1024; // stereo interleaved, 512 frame pairs

/// A single stereo PCM frame captured from the ASIO callback.
#[derive(Debug, Clone)]
pub struct PcmFrame {
    /// Stereo interleaved i16 samples: [L0, R0, L1, R1, ...]
    pub samples: [i16; FRAME_SAMPLES],
    pub timestamp_ns: u64,
    pub sequence: u64,
}

impl Default for PcmFrame {
    fn default() -> Self {
        Self {
            samples: [0i16; FRAME_SAMPLES],
            timestamp_ns: 0,
            sequence: 0,
        }
    }
}
