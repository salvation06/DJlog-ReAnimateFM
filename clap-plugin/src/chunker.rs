//! FrameAccumulator — turns arbitrary host block sizes into fixed 512-pair frames.
//!
//! Allocation-free: the in-progress frame lives inline in the struct.

use crate::{PcmFrame, FRAME_PAIRS};

pub struct FrameAccumulator {
    frame: PcmFrame,
    fill: usize, // stereo pairs written into `frame`
    sequence: u64,
}

impl Default for FrameAccumulator {
    fn default() -> Self {
        Self::new()
    }
}

impl FrameAccumulator {
    pub fn new() -> Self {
        Self { frame: PcmFrame::default(), fill: 0, sequence: 0 }
    }

    /// Append one stereo pair. Calls `emit` with a completed frame whenever 512 pairs are ready.
    #[inline]
    pub fn push_pair(&mut self, left: i16, right: i16, emit: &mut impl FnMut(PcmFrame)) {
        let i = self.fill * 2;
        self.frame.samples[i] = left;
        self.frame.samples[i + 1] = right;
        self.fill += 1;
        if self.fill == FRAME_PAIRS {
            self.frame.sequence = self.sequence;
            self.sequence = self.sequence.wrapping_add(1);
            self.fill = 0;
            emit(self.frame);
        }
    }

    /// Append a planar f32 stereo block of any length.
    pub fn push_planar_f32(&mut self, left: &[f32], right: &[f32], emit: &mut impl FnMut(PcmFrame)) {
        for (&l, &r) in left.iter().zip(right.iter()) {
            self.push_pair(crate::f32_to_i16(l), crate::f32_to_i16(r), emit);
        }
    }

    /// Drop any partially filled frame (e.g. on host reset).
    pub fn reset(&mut self) {
        self.fill = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::FRAME_SAMPLES;

    fn run_blocks(block: usize, blocks: usize) -> Vec<PcmFrame> {
        let mut acc = FrameAccumulator::new();
        let mut out = Vec::new();
        let mut n: u32 = 0;
        for _ in 0..blocks {
            let left: Vec<f32> = (0..block).map(|k| ((n as usize + k) % 1000) as f32 / 32767.0).collect();
            let right: Vec<f32> = left.iter().map(|v| -v).collect();
            acc.push_planar_f32(&left, &right, &mut |f| out.push(f));
            n += block as u32;
        }
        out
    }

    #[test]
    fn emits_exact_frames_for_odd_block_sizes() {
        for &block in &[100usize, 333, 4096, 1, 512] {
            let blocks = 20;
            let frames = run_blocks(block, blocks);
            assert_eq!(frames.len(), block * blocks / FRAME_PAIRS, "block {block}");
            for (i, f) in frames.iter().enumerate() {
                assert_eq!(f.samples.len(), FRAME_SAMPLES);
                assert_eq!(f.sequence, i as u64);
                // Sample continuity: pair k of frame i is global sample i*512+k.
                for k in [0usize, 1, 511] {
                    let g = i * FRAME_PAIRS + k;
                    let expect = ((g % 1000) as f32 / 32767.0 * 32767.0) as i16;
                    assert_eq!(f.samples[k * 2], expect, "block {block} frame {i} pair {k}");
                    assert_eq!(f.samples[k * 2 + 1], -expect);
                }
            }
        }
    }

    #[test]
    fn converts_and_clamps() {
        assert_eq!(crate::f32_to_i16(1.5), 32767);
        assert_eq!(crate::f32_to_i16(-2.0), -32767);
        assert_eq!(crate::f32_to_i16(f32::NAN), 0);
    }
}
