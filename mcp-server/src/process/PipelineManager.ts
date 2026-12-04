import { v4 as uuidv4 } from 'uuid';
import type { PipeReader } from '../features/PipeReader.js';
import { isPcmFrame, isControlEvent } from '../features/PipeReader.js';
import { FrameBuffer } from '../features/FrameBuffer.js';
import { LiveAnalyzer } from '../features/LiveAnalyzer.js';
import { JobRunner } from '../output/JobRunner.js';
import type { ArtifactStore } from '../output/ArtifactStore.js';
import { DEFAULT_MIXER_STATE, type MixerState, type ControlEvent } from '../types/audio.js';
import type { AudioTrackArtifact } from '../types/artifact.js';

interface Capture { jobId: string; startedAt: number }

/**
 * Owns the audio input. A single monitor loop reads frames continuously
 * (feeding the live visualizer); a generation request captures the next
 * `frameBufferSeconds` of fresh audio and hands it to JobRunner.
 * One capture/generation at a time.
 */
export class PipelineManager {
  private monitoring = false;
  private monitorLoop: Promise<void> | null = null;
  private capture: Capture | null = null;
  private activeJob: { jobId: string; done: Promise<AudioTrackArtifact> } | null = null;
  private mixerState: MixerState = { ...DEFAULT_MIXER_STATE };
  private lastFrameAt = 0;
  readonly live = new LiveAnalyzer();

  constructor(
    private readonly reader: PipeReader,
    private readonly buffer: FrameBuffer,
    private readonly runner: JobRunner,
    private readonly store: ArtifactStore,
    private readonly captureTimeoutMs = 30_000,
    private readonly captureSeconds = 4,
  ) {}

  /** Start the monitor loop (idempotent). In real mode this opens the named pipe server. */
  async startMonitor(): Promise<void> {
    if (this.monitoring) return;
    await this.reader.connect();
    this.monitoring = true;
    this.monitorLoop = this.loop().catch((err) => {
      console.error('[PipelineManager] Monitor loop crashed:', err);
      this.monitoring = false;
    });
  }

  async stopMonitor(): Promise<void> {
    this.monitoring = false;
    await this.reader.disconnect().catch(() => {});
    await this.monitorLoop;
    this.monitorLoop = null;
  }

  /** True while audio frames arrived within the last second. */
  get captureConnected(): boolean {
    return Date.now() - this.lastFrameAt < 1000;
  }

  get captureProgress(): number {
    return this.capture ? Math.min(1, this.buffer.sampleCount / this.buffer.capacity) : 0;
  }

  get busyJobId(): string | null {
    return this.capture?.jobId ?? this.activeJob?.jobId ?? null;
  }

  /**
   * Begin a generation: capture the next window of fresh audio, then run the job.
   * Returns immediately with the new artifact (status 'capturing').
   */
  async requestGeneration(): Promise<AudioTrackArtifact> {
    await this.store.init();
    await this.startMonitor();
    const busy = this.busyJobId;
    if (busy) throw new Error(`A generation is already in progress (jobId ${busy}). Poll reanimatefm_status or call reanimatefm_stop.`);
    const jobId = uuidv4();
    this.buffer.clear();
    this.capture = { jobId, startedAt: Date.now() };
    return this.store.create(jobId, { status: 'capturing', message: `Capturing ${Math.round(this.captureSeconds)} s of audio (keep the loop playing)…` });
  }

  /** Cancel the current capture or generation, if any. */
  cancel(): string | null {
    if (this.capture) {
      const { jobId } = this.capture;
      this.capture = null;
      this.buffer.clear();
      this.store.update(jobId, { status: 'failed', error: 'Cancelled by stop', message: 'Cancelled', completedAt: new Date().toISOString() });
      return jobId;
    }
    if (this.activeJob) {
      this.runner.cancel(this.activeJob.jobId);
      return this.activeJob.jobId;
    }
    return null;
  }

  getMixerState(): MixerState { return { ...this.mixerState }; }

  private async loop(): Promise<void> {
    while (this.monitoring) {
      const msg = await this.reader.readFrame(); // always yields; never spins
      if (msg && isPcmFrame(msg)) {
        this.lastFrameAt = Date.now();
        this.live.push(msg);
        if (this.capture) {
          this.buffer.append(msg);
          if (this.buffer.isFull()) this.finishCapture();
        }
      } else if (msg && isControlEvent(msg)) {
        this.applyControlEvent(msg);
      } else if (!msg && !this.reader.isConnected) {
        // No producer: back off so we don't burn CPU, and enforce the capture timeout.
        await new Promise((r) => setTimeout(r, 50));
      }
      // Fail only when audio STOPS arriving, so long captures from slow sources still complete.
      if (this.capture && Date.now() - Math.max(this.capture.startedAt, this.lastFrameAt) > this.captureTimeoutMs) {
        const { jobId } = this.capture;
        this.capture = null;
        const reason = `No audio received within ${Math.round(this.captureTimeoutMs / 1000)} s — is the CLAP plugin or reanimate-feed connected to the pipe?`;
        this.store.update(jobId, { status: 'failed', error: reason, message: reason, completedAt: new Date().toISOString() });
      }
    }
  }

  private finishCapture(): void {
    const { jobId } = this.capture!;
    this.capture = null;
    const frames = this.buffer.getFrames();
    this.buffer.clear();
    const done = this.runner.run(jobId, frames, this.getMixerState()).finally(() => {
      if (this.activeJob?.jobId === jobId) this.activeJob = null;
    });
    this.activeJob = { jobId, done };
  }

  private applyControlEvent(event: ControlEvent): void {
    const v = Math.min(1, Math.max(0, Number(event.value) || 0));
    switch (event.kind) {
      case 'GainChange':
        if (event.channel === 1) this.mixerState.gainChannel1 = v;
        else this.mixerState.gainChannel2 = v;
        break;
      case 'EqChange':
        // Channel field selects the band for EQ events: 1 = low, 2 = mid, 3 = high.
        if ((event.channel as number) === 1) this.mixerState.eqLow = v;
        else if ((event.channel as number) === 3) this.mixerState.eqHigh = v;
        else this.mixerState.eqMid = v;
        break;
      case 'PhantomPower':
        this.mixerState.phantomPower = v > 0.5;
        break;
      case 'Compressor':
        this.mixerState.compressorActive = v > 0.5;
        break;
    }
  }
}
