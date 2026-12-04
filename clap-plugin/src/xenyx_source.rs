//! XenyxAudioSource — real-time capture engine behind the CLAP plugin.
//!
//! - `process_stereo()` runs on the host audio thread: f32 → i16, 512-pair chunking,
//!   push into the SPSC ring. No allocation, no syscalls, no locks.
//! - `activate()` spawns the pipe writer thread; `deactivate()` stops and joins it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

use crate::ring_buffer::SpscProducer;
use crate::{spawn_writer, FrameAccumulator, SpscRingBuffer};

pub struct XenyxAudioSource {
    pipe_path: String,
    producer: Option<SpscProducer>,
    accumulator: FrameAccumulator,
    writer_thread: Option<thread::JoinHandle<()>>,
    stop: Arc<AtomicBool>,
    dropped_frames: u64,
}

impl Default for XenyxAudioSource {
    fn default() -> Self {
        Self::new(crate::PIPE_PATH.to_string())
    }
}

impl XenyxAudioSource {
    pub fn new(pipe_path: String) -> Self {
        Self {
            pipe_path,
            producer: None,
            accumulator: FrameAccumulator::new(),
            writer_thread: None,
            stop: Arc::new(AtomicBool::new(false)),
            dropped_frames: 0,
        }
    }

    pub fn is_active(&self) -> bool {
        self.producer.is_some()
    }

    /// Frames dropped because the ring buffer was full (writer disconnected/slow).
    pub fn dropped_frames(&self) -> u64 {
        self.dropped_frames
    }

    /// Spawn the writer thread. `sample_rate` other than 48 kHz is still streamed
    /// as-is (the reader assumes 48 kHz; resampling is out of scope).
    pub fn activate(&mut self, _sample_rate: f64) -> bool {
        if self.is_active() {
            return true;
        }
        let (producer, consumer) = SpscRingBuffer::new();
        self.stop = Arc::new(AtomicBool::new(false));
        match spawn_writer(self.pipe_path.clone(), consumer, self.stop.clone()) {
            Ok(handle) => {
                self.writer_thread = Some(handle);
                self.producer = Some(producer);
                self.accumulator.reset();
                true
            }
            Err(e) => {
                eprintln!("[ReAnimate] failed to spawn pipe writer: {e}");
                false
            }
        }
    }

    pub fn deactivate(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.producer = None;
        if let Some(t) = self.writer_thread.take() {
            let _ = t.join();
        }
    }

    pub fn reset(&mut self) {
        self.accumulator.reset();
    }

    /// Audio-thread entry: planar stereo f32 block of any length.
    #[inline]
    pub fn process_stereo(&mut self, left: &[f32], right: &[f32]) {
        let Some(producer) = self.producer.as_ref() else { return };
        let dropped = &mut self.dropped_frames;
        self.accumulator.push_planar_f32(left, right, &mut |frame| {
            if !producer.push(frame) {
                *dropped += 1;
            }
        });
    }
}

impl Drop for XenyxAudioSource {
    fn drop(&mut self) {
        self.deactivate();
    }
}
