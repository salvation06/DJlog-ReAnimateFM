//! XenyxAudioSource — ASIO callback handler for Behringer Xenyx Q802USB.
//!
//! Architecture:
//!   - `process()` is called from the ASIO callback at interrupt priority
//!   - It pushes frames into SpscProducer WITHOUT any blocking operations
//!   - A separate thread (started in `activate()`) drains SpscConsumer → PipeWriter
//!
//! This satisfies the Skeptic's P0 requirement: zero syscalls in the ASIO hot path.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use crate::{AudioSource, ControlEvent, PcmFrame, SpscRingBuffer, FRAME_SAMPLES};
use crate::ring_buffer::{SpscProducer, SpscConsumer};
use crate::pipe_writer::PipeWriter;

pub struct XenyxAudioSource {
    producer: Option<SpscProducer>,
    consumer: Option<SpscConsumer>,
    writer_thread: Option<thread::JoinHandle<()>>,
    running: Arc<AtomicBool>,
    sequence: u64,
    pending_events: Vec<ControlEvent>,
}

impl XenyxAudioSource {
    pub fn new() -> Self {
        Self {
            producer: None,
            consumer: None,
            writer_thread: None,
            running: Arc::new(AtomicBool::new(false)),
            sequence: 0,
            pending_events: Vec::new(),
        }
    }

    /// Called from ASIO callback — pushes raw samples into the ring buffer.
    /// MUST be allocation-free and syscall-free.
    pub fn process(&mut self, input_samples: &[f32], _num_frames: usize) {
        if let Some(ref producer) = self.producer {
            let mut frame = PcmFrame {
                samples: [0i16; FRAME_SAMPLES],
                timestamp_ns: 0, // timestamp filled by writer thread
                sequence: self.sequence,
            };
            let copy_len = input_samples.len().min(FRAME_SAMPLES);
            for (i, &s) in input_samples[..copy_len].iter().enumerate() {
                frame.samples[i] = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
            }
            producer.push(frame); // non-blocking, drops if full
            self.sequence += 1;
        }
    }
}

impl AudioSource for XenyxAudioSource {
    fn read_frame(&mut self) -> Option<PcmFrame> {
        // Not used directly — frames flow through ring buffer to pipe writer thread
        None
    }

    fn control_events(&mut self) -> Vec<ControlEvent> {
        std::mem::take(&mut self.pending_events)
    }

    fn activate(&mut self, _sample_rate: f64, _max_frames: usize) {
        let (producer, consumer) = SpscRingBuffer::new();
        self.producer = Some(producer);
        self.running.store(true, Ordering::SeqCst);
        let running = self.running.clone();

        // Spin up the pipe writer thread — this is where syscalls happen, NOT in ASIO callback
        let writer_thread = thread::Builder::new()
            .name("reanimatefm-pipe-writer".into())
            .spawn(move || {
                let mut writer = PipeWriter::new(crate::PIPE_PATH.to_string());
                if let Err(e) = writer.connect() {
                    eprintln!("[PipeWriter] Failed to connect: {e}");
                    return;
                }
                while running.load(Ordering::Relaxed) {
                    if let Some(frame) = consumer.pop() {
                        if let Err(e) = writer.write_pcm_frame(&frame) {
                            eprintln!("[PipeWriter] Write error: {e}");
                        }
                    } else {
                        // Brief sleep to avoid busy-spinning when buffer is empty
                        std::thread::sleep(std::time::Duration::from_micros(100));
                    }
                }
                let _ = writer.disconnect();
            })
            .expect("Failed to spawn pipe writer thread");

        self.writer_thread = Some(writer_thread);
    }

    fn deactivate(&mut self) {
        self.running.store(false, Ordering::SeqCst);
        self.producer = None;
        if let Some(t) = self.writer_thread.take() {
            let _ = t.join();
        }
    }
}
