import type { FeatureExtractor } from './FeatureExtractor.js';
import type { PcmFrame, MixerState, AnalogSignalFrame } from '../types/audio.js';

const SAMPLE_RATE = 48000;

/** Clamps a value to [min, max] and ensures it is finite. */
function clampFinite(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return (min + max) / 2;
  return Math.min(max, Math.max(min, v));
}

export class RealFeatureExtractor implements FeatureExtractor {
  extract(frames: PcmFrame[], mixerState: MixerState): AnalogSignalFrame {
    const mono = this.toMonoFloat(frames);

    const rmsDb = this.computeRmsDb(mono);
    const bandEnergyLow = this.bandEnergy(mono, 60, 100);
    const bandEnergyMid = this.bandEnergy(mono, 2000, 3000);
    const bandEnergyHigh = this.bandEnergy(mono, 10000, 14000);
    const bpmEstimate = this.estimateBpm(mono);
    const dominantPitchHz = this.estimatePitch(mono);

    return {
      timestampMs: Date.now(),
      sequenceId: frames[frames.length - 1]?.sequenceId ?? 0,
      rmsDb: clampFinite(rmsDb, -96, 0),
      bpmEstimate: clampFinite(bpmEstimate, 0, 200),
      dominantPitchHz: clampFinite(dominantPitchHz, 0, 20000),
      bandEnergyLow: clampFinite(bandEnergyLow, 0, 1),
      bandEnergyMid: clampFinite(bandEnergyMid, 0, 1),
      bandEnergyHigh: clampFinite(bandEnergyHigh, 0, 1),
      mixerState,
    };
  }

  private toMonoFloat(frames: PcmFrame[]): Float32Array {
    const total = frames.reduce((s, f) => s + f.samples.length / 2, 0);
    const out = new Float32Array(total);
    let offset = 0;
    for (const f of frames) {
      for (let i = 0; i < f.samples.length; i += 2) {
        const l = (f.samples[i] ?? 0) / 32768;
        const r = (f.samples[i + 1] ?? 0) / 32768;
        out[offset++] = (l + r) * 0.5;
      }
    }
    return out;
  }

  private computeRmsDb(mono: Float32Array): number {
    if (mono.length === 0) return -96;
    let sum = 0;
    for (let i = 0; i < mono.length; i++) sum += (mono[i]! ** 2);
    const rms = Math.sqrt(sum / mono.length);
    if (rms < 1e-10) return -96;
    return clampFinite(20 * Math.log10(rms), -96, 0);
  }

  /** Approximate band energy using simple FFT magnitude bucketing. */
  private bandEnergy(mono: Float32Array, freqLow: number, freqHigh: number): number {
    // Simple DFT over a 2048-sample window
    const N = Math.min(2048, mono.length);
    if (N < 64) return 0;
    const binLow = Math.floor((freqLow * N) / SAMPLE_RATE);
    const binHigh = Math.ceil((freqHigh * N) / SAMPLE_RATE);
    let bandPower = 0;
    let totalPower = 0;
    for (let k = 0; k < N / 2; k++) {
      let re = 0, im = 0;
      for (let n = 0; n < N; n++) {
        const angle = (2 * Math.PI * k * n) / N;
        re += (mono[n] ?? 0) * Math.cos(angle);
        im -= (mono[n] ?? 0) * Math.sin(angle);
      }
      const mag = (re * re + im * im) / (N * N);
      totalPower += mag;
      if (k >= binLow && k <= binHigh) bandPower += mag;
    }
    if (totalPower < 1e-12) return 0;
    return clampFinite(bandPower / totalPower, 0, 1);
  }

  /** Autocorrelation-based BPM estimation. */
  private estimateBpm(mono: Float32Array): number {
    if (mono.length < SAMPLE_RATE) return 0;
    // Onset envelope via half-wave rectification + diff
    const env = new Float32Array(mono.length);
    for (let i = 1; i < mono.length; i++) {
      const diff = Math.abs(mono[i]!) - Math.abs(mono[i - 1]!);
      env[i] = diff > 0 ? diff : 0;
    }
    // Autocorrelation over BPM range 60–200 (lag = 60/BPM * sampleRate)
    const lagMin = Math.floor((60 / 200) * SAMPLE_RATE);
    const lagMax = Math.floor((60 / 60) * SAMPLE_RATE);
    let bestLag = 0;
    let bestCorr = -Infinity;
    const step = 64; // coarse search for speed
    for (let lag = lagMin; lag <= lagMax && lag < env.length; lag += step) {
      let corr = 0;
      const len = Math.min(env.length - lag, 4096);
      for (let i = 0; i < len; i++) corr += (env[i]! * env[i + lag]!);
      if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
    }
    if (bestLag === 0) return 0;
    return clampFinite((60 / bestLag) * SAMPLE_RATE, 60, 200);
  }

  /** Autocorrelation-based pitch estimation (YIN-lite). */
  private estimatePitch(mono: Float32Array): number {
    const W = Math.min(2048, mono.length);
    if (W < 128) return 0;
    const lagMin = Math.floor(SAMPLE_RATE / 2000);
    const lagMax = Math.floor(SAMPLE_RATE / 60);
    let bestLag = 0;
    let bestDiff = Infinity;
    for (let lag = lagMin; lag <= lagMax && lag < W; lag++) {
      let diff = 0;
      for (let i = 0; i < W - lag; i++) {
        const d = (mono[i]!) - (mono[i + lag]!);
        diff += d * d;
      }
      if (diff < bestDiff) { bestDiff = diff; bestLag = lag; }
    }
    if (bestLag === 0 || bestDiff > 0.5) return 0;
    return clampFinite(SAMPLE_RATE / bestLag, 0, 20000);
  }
}
