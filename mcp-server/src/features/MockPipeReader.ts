import type { PipeReader, PipeMessage } from './PipeReader.js';
import type { PcmFrame } from '../types/audio.js';

/** Generates a deterministic 440 Hz sine tone at 48kHz stereo for simulate mode. */
export class MockPipeReader implements PipeReader {
  private _isConnected = false;
  private sequenceId = 0;
  private phaseLeft = 0;
  private phaseRight = 0;
  private readonly freq = 440;
  private readonly sampleRate = 48000;
  private readonly amplitude = 16000;

  get isConnected(): boolean { return this._isConnected; }

  async connect(): Promise<void> {
    this._isConnected = true;
    console.log('[MockPipeReader] Simulate mode active — generating 440 Hz sine tone');
  }

  async readFrame(): Promise<PipeMessage | null> {
    if (!this._isConnected) return null;
    await new Promise((r) => setTimeout(r, 10)); // ~100fps
    return this.generateSineFrame();
  }

  private generateSineFrame(): PcmFrame {
    const FRAME_SIZE = 512;
    const samples = new Int16Array(FRAME_SIZE * 2);
    const step = (2 * Math.PI * this.freq) / this.sampleRate;
    for (let i = 0; i < FRAME_SIZE; i++) {
      samples[i * 2] = Math.round(Math.sin(this.phaseLeft) * this.amplitude);
      samples[i * 2 + 1] = Math.round(Math.sin(this.phaseRight + 0.1) * this.amplitude);
      this.phaseLeft += step;
      this.phaseRight += step;
    }
    if (this.phaseLeft > 2 * Math.PI) this.phaseLeft -= 2 * Math.PI;
    if (this.phaseRight > 2 * Math.PI) this.phaseRight -= 2 * Math.PI;
    return { samples, timestampMs: Date.now(), sequenceId: this.sequenceId++ };
  }

  async disconnect(): Promise<void> {
    this._isConnected = false;
  }
}
