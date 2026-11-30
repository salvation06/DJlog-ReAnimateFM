import type { PipeReader } from '../features/PipeReader.js';
import { isPcmFrame, isControlEvent } from '../features/PipeReader.js';
import { FrameBuffer } from '../features/FrameBuffer.js';
import { JobRunner } from '../output/JobRunner.js';
import { DEFAULT_MIXER_STATE, type MixerState, type ControlEvent } from '../types/audio.js';
import type { AudioTrackArtifact } from '../types/artifact.js';

export class PipelineManager {
  private running = false;
  private mixerState: MixerState = { ...DEFAULT_MIXER_STATE };
  private lastArtifact: AudioTrackArtifact | null = null;

  constructor(
    private readonly reader: PipeReader,
    private readonly buffer: FrameBuffer,
    private readonly runner: JobRunner,
  ) {}

  async start(): Promise<AudioTrackArtifact> {
    if (this.running) throw new Error('Pipeline already running');
    this.running = true;
    await this.reader.connect();
    console.log('[PipelineManager] Pipeline started');

    // Drain the buffer for 4 seconds then generate
    return new Promise((resolve, reject) => {
      const loop = async () => {
        try {
          while (this.running) {
            const msg = await this.reader.readFrame();
            if (!msg) continue;
            if (isPcmFrame(msg)) {
              this.buffer.append(msg);
              if (this.buffer.isFull()) {
                this.running = false;
                const artifact = await this.runner.run(this.mixerState);
                this.lastArtifact = artifact;
                resolve(artifact);
                return;
              }
            } else if (isControlEvent(msg)) {
              this.applyControlEvent(msg);
            }
          }
        } catch (err) {
          reject(err);
        }
      };
      loop();
    });
  }

  stop(): void {
    this.running = false;
    this.reader.disconnect().catch(() => {});
  }

  getLastArtifact(): AudioTrackArtifact | null { return this.lastArtifact; }
  getMixerState(): MixerState { return { ...this.mixerState }; }

  private applyControlEvent(event: ControlEvent): void {
    switch (event.kind) {
      case 'GainChange':
        if (event.channel === 1) this.mixerState.gainChannel1 = event.value;
        else this.mixerState.gainChannel2 = event.value;
        break;
      case 'EqChange':
        // value encodes band in upper nibble, level in lower — simplified
        this.mixerState.eqMid = event.value;
        break;
      case 'PhantomPower':
        this.mixerState.phantomPower = event.value > 0.5;
        break;
      case 'Compressor':
        this.mixerState.compressorActive = event.value > 0.5;
        break;
    }
  }
}
