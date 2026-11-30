/**
 * Core audio types — Tier 1 & Tier 2 data contracts
 * All values in AnalogSignalFrame must be finite numbers within defined ranges.
 */

export interface PcmFrame {
  /** 1024 Int16 values: stereo interleaved (L0,R0,L1,R1,...), 512 frame pairs at 48kHz */
  samples: Int16Array;
  timestampMs: number;
  sequenceId: number;
}

export type ControlKind = 'GainChange' | 'EqChange' | 'PhantomPower' | 'Compressor';

export interface ControlEvent {
  timestampMs: number;
  kind: ControlKind;
  channel: 1 | 2;
  /** Normalized 0.0–1.0 */
  value: number;
}

export interface MixerState {
  gainChannel1: number;   // 0.0–1.0
  gainChannel2: number;   // 0.0–1.0
  eqLow: number;          // 0.0–1.0  (80 Hz band)
  eqMid: number;          // 0.0–1.0  (2.5 kHz band)
  eqHigh: number;         // 0.0–1.0  (12 kHz band)
  compressorActive: boolean;
  phantomPower: boolean;
}

export interface AnalogSignalFrame {
  timestampMs: number;
  sequenceId: number;
  /** dBFS range [-96, 0] */
  rmsDb: number;
  /** BPM 60–200, or 0 if undetected */
  bpmEstimate: number;
  /** Hz, or 0 if silent */
  dominantPitchHz: number;
  /** Normalized energy at 80 Hz band [0,1] */
  bandEnergyLow: number;
  /** Normalized energy at 2.5 kHz band [0,1] */
  bandEnergyMid: number;
  /** Normalized energy at 12 kHz band [0,1] */
  bandEnergyHigh: number;
  mixerState: MixerState;
}

export const DEFAULT_MIXER_STATE: MixerState = {
  gainChannel1: 0.5,
  gainChannel2: 0.5,
  eqLow: 0.5,
  eqMid: 0.5,
  eqHigh: 0.5,
  compressorActive: false,
  phantomPower: false,
};

/** Wire protocol frame header magic bytes written by CLAP plugin */
export const PIPE_MAGIC = 0x52454e4d; // "RENM"
export const PIPE_TYPE_PCM = 0x00;
export const PIPE_TYPE_CONTROL = 0x01;
