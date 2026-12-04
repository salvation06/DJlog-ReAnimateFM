import type { PcmFrame } from '../types/audio.js';
import { bandEnergies, estimateBpm, estimatePitch, rmsDb, waveform, SAMPLE_RATE } from './dsp.js';

export interface LiveFeatures {
  timestampMs: number;
  rmsDb: number;
  bandEnergyLow: number;
  bandEnergyMid: number;
  bandEnergyHigh: number;
  bpmEstimate: number;
  dominantPitchHz: number;
  waveform: number[];
}

const SILENT: LiveFeatures = {
  timestampMs: 0, rmsDb: -96, bandEnergyLow: 0, bandEnergyMid: 0, bandEnergyHigh: 0,
  bpmEstimate: 0, dominantPitchHz: 0, waveform: [],
};

/**
 * Continuous, cheap analysis for the visualizer: keeps a 4 s mono ring and
 * recomputes level/bands/pitch/waveform every ~100 ms and tempo every ~1 s.
 */
export class LiveAnalyzer {
  private ring: Float32Array;
  private write = 0;
  private filled = 0;
  private lastFast = 0;
  private lastBpm = 0;
  private bpm = 0;
  private pitch = 0;
  private pitchAt = 0;
  private current: LiveFeatures = { ...SILENT };

  constructor(seconds = 4) {
    this.ring = new Float32Array(seconds * SAMPLE_RATE);
  }

  push(frame: PcmFrame): void {
    const s = frame.samples;
    const n = s.length >> 1;
    for (let i = 0; i < n; i++) {
      this.ring[this.write] = ((s[2 * i] ?? 0) + (s[2 * i + 1] ?? 0)) / 65536;
      this.write = (this.write + 1) % this.ring.length;
    }
    this.filled = Math.min(this.ring.length, this.filled + n);

    const now = Date.now();
    if (now - this.lastFast >= 100) {
      this.lastFast = now;
      const recent = this.tail(8192);
      const bands = bandEnergies(recent, 4096);
      if (now - this.lastBpm >= 1000) {
        this.lastBpm = now;
        this.bpm = estimateBpm(this.tail(this.filled));
      }
      const p = estimatePitch(recent, 3);
      if (p > 0) { this.pitch = p; this.pitchAt = now; }
      else if (now - this.pitchAt > 1000) this.pitch = 0;
      this.current = {
        timestampMs: now,
        rmsDb: rmsDb(recent, recent.length - Math.min(recent.length, 4800)),
        bandEnergyLow: bands.low,
        bandEnergyMid: bands.mid,
        bandEnergyHigh: bands.high,
        bpmEstimate: this.bpm,
        dominantPitchHz: this.pitch,
        waveform: waveform(recent, 512, 4800),
      };
    }
  }

  /** Most recent `n` samples in chronological order. */
  private tail(n: number): Float32Array {
    n = Math.min(n, this.filled);
    const out = new Float32Array(n);
    const start = (this.write - n + this.ring.length) % this.ring.length;
    const first = Math.min(n, this.ring.length - start);
    out.set(this.ring.subarray(start, start + first), 0);
    if (first < n) out.set(this.ring.subarray(0, n - first), first);
    return out;
  }

  get latest(): LiveFeatures { return this.current; }

  reset(): void {
    this.filled = 0;
    this.bpm = 0;
    this.pitch = 0;
    this.current = { ...SILENT, timestampMs: Date.now() };
  }
}
