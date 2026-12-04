import type { PcmFrame } from '../types/audio.js';

/** Sliding window buffer holding up to `maxSeconds` of 48kHz stereo PCM. */
export class FrameBuffer {
  private frames: PcmFrame[] = [];
  private totalSamples = 0;
  private readonly maxSamples: number;

  constructor(maxSeconds: number, sampleRate: number) {
    this.maxSamples = maxSeconds * sampleRate * 2; // stereo
  }

  append(frame: PcmFrame): void {
    this.frames.push(frame);
    this.totalSamples += frame.samples.length;
    // Drop oldest frames only while the rest still fills capacity. (Evicting whenever
    // total > max never reaches "full" when capacity isn't a whole number of frames,
    // e.g. 18 s = 1687.5 frames of 1024 samples, so the capture never completed.)
    while (this.frames.length > 1 && this.totalSamples - this.frames[0]!.samples.length >= this.maxSamples) {
      const dropped = this.frames.shift()!;
      this.totalSamples -= dropped.samples.length;
    }
  }

  isFull(): boolean {
    return this.totalSamples >= this.maxSamples;
  }

  getFrames(): PcmFrame[] {
    return [...this.frames];
  }

  /** Flatten all frames into a single Int16Array (stereo interleaved). */
  flatten(): Int16Array {
    const out = new Int16Array(this.totalSamples);
    let offset = 0;
    for (const f of this.frames) {
      out.set(f.samples, offset);
      offset += f.samples.length;
    }
    return out;
  }

  clear(): void {
    this.frames = [];
    this.totalSamples = 0;
  }

  get sampleCount(): number { return this.totalSamples; }
  /** Interleaved sample capacity (seconds × rate × 2). */
  get capacity(): number { return this.maxSamples; }
  get frameCount(): number { return this.frames.length; }
}
