import type { FeatureExtractor } from './FeatureExtractor.js';
import type { PcmFrame, MixerState, AnalogSignalFrame } from '../types/audio.js';

/** Returns a deterministic AnalogSignalFrame — no computation, instant. */
export class MockFeatureExtractor implements FeatureExtractor {
  extract(_frames: PcmFrame[], mixerState: MixerState): AnalogSignalFrame {
    return {
      timestampMs: Date.now(),
      sequenceId: 1,
      rmsDb: -18.0,
      bpmEstimate: 120,
      dominantPitchHz: 440,
      bandEnergyLow: 0.6,
      bandEnergyMid: 0.4,
      bandEnergyHigh: 0.3,
      mixerState,
    };
  }
}
