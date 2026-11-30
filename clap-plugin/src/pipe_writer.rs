//! PipeWriter — writes length-prefixed frames to the Windows named pipe.
//!
//! Wire protocol (8-byte header):
//!   bytes 0-3: magic = 0x52454E4D (big-endian u32)
//!   byte  4:   type  = 0x00 (PCM) | 0x01 (Control JSON)
//!   bytes 5-7: length = payload byte count (big-endian u24)

use std::io::Write;
use crate::{ControlEvent, PcmFrame, FRAME_SAMPLES, PIPE_MAGIC, PIPE_TYPE_CONTROL, PIPE_TYPE_PCM};

#[cfg(target_os = "windows")]
use std::fs::OpenOptions;
#[cfg(target_os = "windows")]
use std::io::BufWriter;

pub struct PipeWriter {
    path: String,
    #[cfg(target_os = "windows")]
    writer: Option<BufWriter<std::fs::File>>,
    #[cfg(not(target_os = "windows"))]
    writer: Option<std::io::Cursor<Vec<u8>>>, // stub for non-Windows
}

impl PipeWriter {
    pub fn new(path: String) -> Self {
        Self { path, writer: None }
    }

    pub fn connect(&mut self) -> std::io::Result<()> {
        #[cfg(target_os = "windows")]
        {
            let file = OpenOptions::new().write(true).open(&self.path)?;
            self.writer = Some(BufWriter::new(file));
            Ok(())
        }
        #[cfg(not(target_os = "windows"))]
        {
            // Non-Windows stub: write to an in-memory buffer (for testing)
            self.writer = Some(std::io::Cursor::new(Vec::new()));
            Ok(())
        }
    }

    pub fn disconnect(&mut self) -> std::io::Result<()> {
        self.writer = None;
        Ok(())
    }

    /// Write a PCM frame with 8-byte header. Called from pipe writer thread.
    pub fn write_pcm_frame(&mut self, frame: &PcmFrame) -> std::io::Result<()> {
        // Build payload: 8 bytes timestamp_ns + 8 bytes sequence + samples
        let sample_bytes = FRAME_SAMPLES * 2;
        let payload_len = 8 + 8 + sample_bytes;
        let mut payload = vec![0u8; payload_len];

        payload[0..8].copy_from_slice(&frame.timestamp_ns.to_be_bytes());
        payload[8..16].copy_from_slice(&frame.sequence.to_be_bytes());
        for (i, &s) in frame.samples.iter().enumerate() {
            let off = 16 + i * 2;
            payload[off] = (s >> 8) as u8;
            payload[off + 1] = s as u8;
        }
        self.write_framed(PIPE_TYPE_PCM, &payload)
    }

    /// Write a control event as JSON with 8-byte header.
    pub fn write_control_event(&mut self, event: &ControlEvent) -> std::io::Result<()> {
        let json = serde_json::to_vec(event)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        self.write_framed(PIPE_TYPE_CONTROL, &json)
    }

    fn write_framed(&mut self, msg_type: u8, payload: &[u8]) -> std::io::Result<()> {
        let writer = self.writer.as_mut().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotConnected, "pipe not connected")
        })?;
        let len = payload.len();
        assert!(len <= 0xFF_FFFF, "payload too large for uint24");
        let mut header = [0u8; 8];
        header[0..4].copy_from_slice(&PIPE_MAGIC.to_be_bytes());
        header[4] = msg_type;
        header[5] = ((len >> 16) & 0xFF) as u8;
        header[6] = ((len >> 8) & 0xFF) as u8;
        header[7] = (len & 0xFF) as u8;
        writer.write_all(&header)?;
        writer.write_all(payload)?;
        writer.flush()
    }
}
