//! Mock AudioSource — generates a 440 Hz sine tone without hardware.

use std::f64::consts::PI;
use crate::{AudioSource, PcmFrame, ControlEvent, FRAME_SAMPLES};

pub struct MockAudioSource {
    phase: f64,
    sample_rate: f64,
    sequence: u64,
}

impl MockAudioSource {
    pub fn new() -> Self {
        Self { phase: 0.0, sample_rate: 48000.0, sequence: 0 }
    }
}

impl AudioSource for MockAudioSource {
    fn read_frame(&mut self) -> Option<PcmFrame> {
        let freq = 440.0;
        let step = 2.0 * PI * freq / self.sample_rate;
        let mut samples = [0i16; FRAME_SAMPLES];
        for i in 0..(FRAME_SAMPLES / 2) {
            let val = (self.phase.sin() * 16000.0) as i16;
            samples[i * 2] = val;
            samples[i * 2 + 1] = val;
            self.phase += step;
            if self.phase > 2.0 * PI { self.phase -= 2.0 * PI; }
        }
        let frame = PcmFrame {
            samples,
            timestamp_ns: 0,
            sequence: self.sequence,
        };
        self.sequence += 1;
        Some(frame)
    }

    fn control_events(&mut self) -> Vec<ControlEvent> { vec![] }
    fn activate(&mut self, sample_rate: f64, _max_frames: usize) { self.sample_rate = sample_rate; }
    fn deactivate(&mut self) {}
}
