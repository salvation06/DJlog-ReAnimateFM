//! MockAudioSource — musical test signal without hardware:
//! 220 Hz sine + a decaying kick-like thump every 0.5 s (120 BPM).

use std::f64::consts::TAU;

pub struct MockAudioSource {
    sample_rate: f64,
    n: u64,
}

impl MockAudioSource {
    pub fn new(sample_rate: f64) -> Self {
        Self { sample_rate, n: 0 }
    }

    /// Next stereo sample pair as i16.
    pub fn next_pair(&mut self) -> (i16, i16) {
        let t = self.n as f64 / self.sample_rate;
        self.n += 1;
        let tone = 0.25 * (TAU * 220.0 * t).sin();
        // Kick: pitch sweep 150 → 45 Hz with fast exponential decay, every 0.5 s.
        let beat_t = t % 0.5;
        // Phase = integral of freq over beat_t.
        let phase = TAU * (45.0 * beat_t + 105.0 * 0.03 * (1.0 - (-beat_t / 0.03).exp()));
        let kick = 0.7 * (-beat_t / 0.12).exp() * phase.sin();
        let s = crate::f32_to_i16((tone + kick) as f32);
        (s, s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kick_energy_peaks_on_the_beat() {
        let mut m = MockAudioSource::new(48_000.0);
        let mut energy = [0f64; 2];
        for i in 0..48_000 {
            let (l, _) = m.next_pair();
            let x = l as f64 / 32768.0;
            // first 50ms after each beat vs. 200-250 ms after
            let pos = i % 24_000;
            if pos < 2_400 {
                energy[0] += x * x;
            } else if (9_600..12_000).contains(&pos) {
                energy[1] += x * x;
            }
        }
        assert!(energy[0] > 3.0 * energy[1], "{energy:?}");
    }
}
