import { v4 as uuidv4 } from 'uuid';
import * as fs from 'fs';
import type { SongGenerationAdapter } from '../adapters/SongGenerationAdapter.js';
import type { Mp3Encoder } from './Mp3Encoder.js';
import { ArtifactStore } from './ArtifactStore.js';
import { FrameBuffer } from '../features/FrameBuffer.js';
import type { FeatureExtractor } from '../features/FeatureExtractor.js';
import { PromptBuilder } from '../features/PromptBuilder.js';
import type { MixerState, AnalogSignalFrame } from '../types/audio.js';
import type { AudioTrackArtifact } from '../types/artifact.js';

export type VisualizerCallback = (frame: AnalogSignalFrame) => void;

export class JobRunner {
  private promptBuilder = new PromptBuilder();
  private currentJobId: string | null = null;
  public onVisualizerFrame: VisualizerCallback | null = null;

  constructor(
    private readonly adapter: SongGenerationAdapter,
    private readonly encoder: Mp3Encoder,
    private readonly store: ArtifactStore,
    private readonly extractor: FeatureExtractor,
    private readonly frameBuffer: FrameBuffer,
  ) {}

  async run(mixerState: MixerState): Promise<AudioTrackArtifact> {
    const frames = this.frameBuffer.getFrames();
    const signalFrame = this.extractor.extract(frames, mixerState);

    // Emit to visualizer
    this.onVisualizerFrame?.(signalFrame);

    // Build audio clip WAV from buffer
    const rawSamples = this.frameBuffer.flatten();
    const wavBuffer = this.samplesToWav(rawSamples);

    const prompt = this.promptBuilder.build(signalFrame, wavBuffer);
    const jobId = uuidv4();
    this.currentJobId = jobId;

    const artifact = this.store.create(jobId, prompt.id);

    // Submit to AI adapter
    let aceJobId: string;
    try {
      aceJobId = await this.adapter.generate(prompt);
      this.store.update(jobId, { status: 'generating', aceStepGenerationId: aceJobId });
    } catch (err) {
      this.store.update(jobId, { status: 'failed', error: String(err) });
      return this.store.get(jobId)!;
    }

    // Poll for completion (max 10 minutes)
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5000));
      const status = await this.adapter.pollStatus(aceJobId);
      this.store.updateStatus(jobId, status === 'ready' ? 'ready' : status);
      if (status === 'ready') break;
      if (status === 'failed') {
        this.store.update(jobId, { status: 'failed', error: 'ACE-Step reported failure' });
        return this.store.get(jobId)!;
      }
    }

    // Download and encode to MP3
    try {
      const audioBuffer = await this.adapter.downloadResult(aceJobId);
      const mp3Path = this.store.mp3PathFor(jobId);
      await this.encoder.encode(audioBuffer, mp3Path);
      const stat = await fs.promises.stat(mp3Path);
      this.store.update(jobId, {
        status: 'ready',
        mp3Path,
        mp3SizeBytes: stat.size,
        durationSeconds: 30,
        completedAt: new Date().toISOString(),
      });
    } catch (err) {
      this.store.update(jobId, { status: 'failed', error: `Encode failed: ${err}` });
    }

    return this.store.get(jobId)!;
  }

  getCurrentJobId(): string | null { return this.currentJobId; }

  private samplesToWav(samples: Int16Array): Buffer {
    const dataSize = samples.length * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(2, 22); buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(192000, 28);
    buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
    for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i]!, 44 + i * 2);
    return buf;
  }
}
