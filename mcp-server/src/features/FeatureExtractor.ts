import type { PcmFrame, MixerState, AnalogSignalFrame } from '../types/audio.js';

export interface FeatureExtractor {
  extract(frames: PcmFrame[], mixerState: MixerState): AnalogSignalFrame;
}
