//! PipeWriter — writes length-prefixed frames to the Windows named pipe (as a client).
//!
//! Wire protocol (8-byte header):
//!   bytes 0-3: magic = 0x52454E4D (big-endian u32)
//!   byte  4:   type  = 0x00 (PCM) | 0x01 (Control JSON)
//!   bytes 5-7: length = payload byte count (big-endian u24)
//!
//! PCM payload: timestamp_ms u64 BE | sequence u64 BE | 1024 × i16 BE interleaved stereo.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crate::ring_buffer::SpscConsumer;
use crate::{ControlEvent, PcmFrame, FRAME_SAMPLES, PIPE_MAGIC, PIPE_TYPE_CONTROL, PIPE_TYPE_PCM};

/// PCM payload size: 8 (timestamp) + 8 (sequence) + 2048 (samples) = 2064 bytes.
pub const PCM_PAYLOAD_LEN: usize = 16 + FRAME_SAMPLES * 2;
const RECONNECT_INTERVAL: Duration = Duration::from_millis(500);
const ERROR_LOG_INTERVAL: Duration = Duration::from_secs(5);

/// Encode the 8-byte message header.
pub fn encode_header(msg_type: u8, payload_len: usize) -> [u8; 8] {
    assert!(payload_len <= 0xFF_FFFF, "payload too large for uint24");
    let mut header = [0u8; 8];
    header[0..4].copy_from_slice(&PIPE_MAGIC.to_be_bytes());
    header[4] = msg_type;
    header[5] = (payload_len >> 16) as u8;
    header[6] = (payload_len >> 8) as u8;
    header[7] = payload_len as u8;
    header
}

/// Encode a full PCM message (header + payload) into `out` (cleared first).
pub fn encode_pcm_message(frame: &PcmFrame, out: &mut Vec<u8>) {
    out.clear();
    out.extend_from_slice(&encode_header(PIPE_TYPE_PCM, PCM_PAYLOAD_LEN));
    out.extend_from_slice(&frame.timestamp_ms.to_be_bytes());
    out.extend_from_slice(&frame.sequence.to_be_bytes());
    for &s in frame.samples.iter() {
        out.extend_from_slice(&s.to_be_bytes());
    }
}

/// Encode a full control message (header + JSON payload) into `out` (cleared first).
pub fn encode_control_message(event: &ControlEvent, out: &mut Vec<u8>) -> io::Result<()> {
    let json = serde_json::to_vec(event).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    out.clear();
    out.extend_from_slice(&encode_header(PIPE_TYPE_CONTROL, json.len()));
    out.extend_from_slice(&json);
    Ok(())
}

pub struct PipeWriter {
    path: String,
    file: Option<File>,
    scratch: Vec<u8>,
}

impl PipeWriter {
    pub fn new(path: String) -> Self {
        Self { path, file: None, scratch: Vec::with_capacity(8 + PCM_PAYLOAD_LEN) }
    }

    pub fn is_connected(&self) -> bool {
        self.file.is_some()
    }

    /// Open the named pipe as a client (the Node MCP server is the pipe server).
    pub fn connect(&mut self) -> io::Result<()> {
        self.file = Some(OpenOptions::new().write(true).open(&self.path)?);
        Ok(())
    }

    pub fn disconnect(&mut self) {
        self.file = None;
    }

    /// Write a PCM frame (one write call per message so messages never interleave).
    pub fn write_pcm_frame(&mut self, frame: &PcmFrame) -> io::Result<()> {
        let mut buf = std::mem::take(&mut self.scratch);
        encode_pcm_message(frame, &mut buf);
        let res = self.write_raw(&buf);
        self.scratch = buf;
        res
    }

    /// Write a control event as a JSON message.
    pub fn write_control_event(&mut self, event: &ControlEvent) -> io::Result<()> {
        let mut buf = Vec::new();
        encode_control_message(event, &mut buf)?;
        self.write_raw(&buf)
    }

    fn write_raw(&mut self, bytes: &[u8]) -> io::Result<()> {
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotConnected, "pipe not connected"))?;
        file.write_all(bytes)?;
        file.flush()
    }
}

/// Rate-limited stderr logger so a missing server doesn't spam the console.
struct ErrorLog {
    last: Option<Instant>,
    suppressed: u64,
}

impl ErrorLog {
    fn log(&mut self, msg: &str) {
        let now = Instant::now();
        match self.last {
            Some(t) if now.duration_since(t) < ERROR_LOG_INTERVAL => self.suppressed += 1,
            _ => {
                if self.suppressed > 0 {
                    eprintln!("[PipeWriter] {msg} (+{} similar suppressed)", self.suppressed);
                } else {
                    eprintln!("[PipeWriter] {msg}");
                }
                self.last = Some(now);
                self.suppressed = 0;
            }
        }
    }
}

/// Sleep up to `total`, waking early if `stop` is set.
fn sleep_unless_stopped(stop: &AtomicBool, total: Duration) {
    let step = Duration::from_millis(50);
    let end = Instant::now() + total;
    while !stop.load(Ordering::Relaxed) {
        let now = Instant::now();
        if now >= end {
            break;
        }
        thread::sleep(step.min(end - now));
    }
}

/// Spawn the pipe writer thread: connects as a client (retrying every 500 ms),
/// drains `consumer`, stamps wall-clock timestamps, and reconnects on broken pipe.
/// Set `stop` to true and join the handle to shut down.
pub fn spawn_writer(
    path: String,
    consumer: SpscConsumer,
    stop: Arc<AtomicBool>,
) -> io::Result<thread::JoinHandle<()>> {
    thread::Builder::new()
        .name("reanimatefm-pipe-writer".into())
        .spawn(move || run_writer(path, consumer, stop))
}

fn run_writer(path: String, consumer: SpscConsumer, stop: Arc<AtomicBool>) {
    let mut writer = PipeWriter::new(path.clone());
    let mut errors = ErrorLog { last: None, suppressed: 0 };
    while !stop.load(Ordering::Relaxed) {
        if !writer.is_connected() {
            match writer.connect() {
                Ok(()) => {
                    // Audio queued while disconnected is stale; start fresh.
                    let dropped = consumer.clear();
                    eprintln!("[PipeWriter] connected to {path} (dropped {dropped} stale frames)");
                    errors.last = None;
                }
                Err(e) => {
                    errors.log(&format!("connect {path} failed: {e}; retrying every 500ms"));
                    sleep_unless_stopped(&stop, RECONNECT_INTERVAL);
                    continue;
                }
            }
        }
        match consumer.pop() {
            Some(mut frame) => {
                frame.timestamp_ms = crate::unix_ms_now();
                if let Err(e) = writer.write_pcm_frame(&frame) {
                    errors.log(&format!("write failed ({e}); reconnecting"));
                    writer.disconnect();
                }
            }
            None => thread::sleep(Duration::from_millis(1)),
        }
    }
    writer.disconnect();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_bytes_exact() {
        assert_eq!(encode_header(0x00, 2064), [0x52, 0x45, 0x4E, 0x4D, 0x00, 0x00, 0x08, 0x10]);
        assert_eq!(encode_header(0x01, 0x12_34_56), [b'R', b'E', b'N', b'M', 0x01, 0x12, 0x34, 0x56]);
        assert_eq!(encode_header(0x01, 0), [b'R', b'E', b'N', b'M', 0x01, 0, 0, 0]);
    }

    #[test]
    #[should_panic]
    fn header_rejects_oversize() {
        encode_header(0x00, 0x100_0000);
    }

    #[test]
    fn pcm_payload_layout() {
        let mut f = PcmFrame { timestamp_ms: 0x0102_0304_0506_0708, sequence: 42, ..PcmFrame::default() };
        f.samples[0] = 0x1234;
        f.samples[1] = -2; // 0xFFFE
        f.samples[1023] = i16::MIN;
        let mut out = Vec::new();
        encode_pcm_message(&f, &mut out);
        assert_eq!(out.len(), 8 + 2064);
        assert_eq!(&out[0..8], &[0x52, 0x45, 0x4E, 0x4D, 0x00, 0x00, 0x08, 0x10]);
        assert_eq!(&out[8..16], &[1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(&out[16..24], &42u64.to_be_bytes());
        assert_eq!(&out[24..26], &[0x12, 0x34]);
        assert_eq!(&out[26..28], &[0xFF, 0xFE]);
        assert_eq!(&out[out.len() - 2..], &[0x80, 0x00]);
    }

    #[test]
    fn control_message_framing() {
        let ev = ControlEvent::gain(2, 0.25);
        let mut out = Vec::new();
        encode_control_message(&ev, &mut out).unwrap();
        let len = ((out[5] as usize) << 16) | ((out[6] as usize) << 8) | out[7] as usize;
        assert_eq!(&out[0..5], &[0x52, 0x45, 0x4E, 0x4D, 0x01]);
        assert_eq!(len, out.len() - 8);
        let json = std::str::from_utf8(&out[8..]).unwrap();
        assert!(json.contains("\"kind\":\"GainChange\"") && json.contains("\"timestampMs\""));
    }
}
