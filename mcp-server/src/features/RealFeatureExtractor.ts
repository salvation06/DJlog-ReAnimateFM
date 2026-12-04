import type { FeatureExtractor } from './FeatureExtractor.js';
import type { PcmFrame, MixerState, AnalogSignalFrame } from '../types/audio.js';
import { bandEnergies, clampFinite, estimateBpm, estimatePitch, rmsDb } from './dsp.js';

/**
 * Computes real audio features from a window of stereo PCM frames.
 * See dsp.ts for the algorithms. Every output is finite and clamped to the
 * AnalogSignalFrame contract (PBT-1).
 */
export class RealFeatureExtractor implements FeatureExtractor {
  extract(frames: PcmFrame[], mixerState: MixerState): AnalogSignalFrame {
    const mono = this.toMonoFloat(frames);
    const bands = bandEnergies(mono);

    return {
      timestampMs: Date.now(),
      sequenceId: frames[frames.length - 1]?.sequenceId ?? 0,
      rmsDb: clampFinite(rmsDb(mono), -96, 0, -96),
      bpmEstimate: clampFinite(estimateBpm(mono), 0, 200, 0),
      dominantPitchHz: clampFinite(estimatePitch(mono, 16), 0, 20000, 0),
      bandEnergyLow: bands.low,
      bandEnergyMid: bands.mid,
      bandEnergyHigh: bands.high,
      mixerState: { ...mixerState },
    };
  }

  private toMonoFloat(frames: PcmFrame[]): Float32Array {
    const total = frames.reduce((s, f) => s + (f.samples.length >> 1), 0);
    const out = new Float32Array(total);
    let offset = 0;
    for (const f of frames) {
      const n = f.samples.length >> 1;
      for (let i = 0; i < n; i++) {
        out[offset++] = ((f.samples[2 * i] ?? 0) + (f.samples[2 * i + 1] ?? 0)) / 65536;
      }
    }
    return out;
  }
}
