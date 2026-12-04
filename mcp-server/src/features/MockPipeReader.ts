import type { PipeReader, PipeMessage } from './PipeReader.js';
import type { PcmFrame } from '../types/audio.js';

const SAMPLE_RATE = 48000;
const FRAME_SIZE = 512; // stereo frame pairs per message (≈10.7 ms)

/**
 * Simulate-mode audio source. Produces a deterministic, wall-clock-paced
 * 48 kHz stereo test signal: a 440 Hz (A4) tone, a 120 BPM kick drum and
 * off-beat hi-hats — enough structure for the real feature extractor to
 * detect tempo, pitch and band energy without any hardware.
 */
export class MockPipeReader implements PipeReader {
  private _isConnected = false;
  private sequenceId = 0;
  private sampleIndex = 0;
  private startedAt = 0;
  private noiseSeed = 0x1234567;

  constructor(private readonly bpm = 120) {}

  get isConnected(): boolean { return this._isConnected; }

  async connect(): Promise<void> {
    this._isConnected = true;
    this.startedAt = Date.now();
    this.sequenceId = 0;
    this.sampleIndex = 0;
    console.error(`[MockPipeReader] Simulate mode — synthetic ${this.bpm} BPM test signal (A4 tone + kick + hats)`);
  }

  async readFrame(): Promise<PipeMessage | null> {
    if (!this._isConnected) return null;
    const dueSamples = ((Date.now() - this.startedAt) * SAMPLE_RATE) / 1000;
    // If we fell far behind (e.g. event loop stalled), skip ahead instead of bursting.
    if (dueSamples - this.sampleIndex > SAMPLE_RATE) this.sampleIndex = Math.floor(dueSamples) - FRAME_SIZE;
    if (this.sampleIndex + FRAME_SIZE > dueSamples) {
      const waitMs = ((this.sampleIndex + FRAME_SIZE - dueSamples) * 1000) / SAMPLE_RATE;
      await new Promise((r) => setTimeout(r, Math.max(1, Math.ceil(waitMs))));
      if (!this._isConnected) return null;
    }
    return this.generateFrame();
  }

  private noise(): number {
    // LCG → deterministic white noise in [-1, 1]
    this.noiseSeed = (Math.imul(this.noiseSeed, 1664525) + 1013904223) >>> 0;
    return this.noiseSeed / 0x7fffffff - 1;
  }

  private generateFrame(): PcmFrame {
    const samples = new Int16Array(FRAME_SIZE * 2);
    const beatLen = (60 / this.bpm) * SAMPLE_RATE;
    for (let i = 0; i < FRAME_SIZE; i++) {
      const n = this.sampleIndex + i;
      const t = n / SAMPLE_RATE;
      const posInBeat = n % beatLen;
      const tb = posInBeat / SAMPLE_RATE;
      // Kick: pitch-swept sine with fast decay at every beat.
      const kick = Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-tb * 30)) * tb) * Math.exp(-tb * 9);
      // Hat: short noise burst on the off-beat.
      const offPos = (posInBeat - beatLen / 2 + beatLen) % beatLen;
      const hat = offPos < 0.04 * SAMPLE_RATE ? this.noise() * Math.exp(-(offPos / SAMPLE_RATE) * 120) : 0;
      // Tone: A4 with slight stereo detune.
      const toneL = Math.sin(2 * Math.PI * 440 * t);
      const toneR = Math.sin(2 * Math.PI * 440 * t + 0.1);
      const l = 0.45 * kick + 0.12 * hat + 0.22 * toneL;
      const r = 0.45 * kick + 0.12 * hat + 0.22 * toneR;
      samples[i * 2] = Math.round(Math.max(-1, Math.min(1, l)) * 32767);
      samples[i * 2 + 1] = Math.round(Math.max(-1, Math.min(1, r)) * 32767);
    }
    this.sampleIndex += FRAME_SIZE;
    return { samples, timestampMs: Date.now(), sequenceId: this.sequenceId++ };
  }

  async disconnect(): Promise<void> {
    this._isConnected = false;
  }
}
