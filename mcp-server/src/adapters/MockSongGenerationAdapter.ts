import type { SongGenerationAdapter } from './SongGenerationAdapter.js';
import type { SongGenerationPrompt } from '../types/prompt.js';
import type { JobStatus } from '../types/artifact.js';

/**
 * Mock adapter — returns a minimal valid WAV buffer in <100ms.
 * No network, no GPU, no API key required.
 */
export class MockSongGenerationAdapter implements SongGenerationAdapter {
  private jobs = new Map<string, JobStatus>();

  async connect(): Promise<void> {
    console.log('[MockSongGenerationAdapter] Simulate mode: no external service needed');
  }

  async generate(prompt: SongGenerationPrompt): Promise<string> {
    const jobId = `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.jobs.set(jobId, 'queued');
    // Simulate processing delay
    setTimeout(() => this.jobs.set(jobId, 'ready'), 80);
    console.log(`[MockAdapter] Job ${jobId} created for prompt: "${prompt.textPrompt.slice(0, 60)}..."`);
    return jobId;
  }

  async pollStatus(jobId: string): Promise<JobStatus> {
    return this.jobs.get(jobId) ?? 'failed';
  }

  async downloadResult(_jobId: string): Promise<Buffer> {
    // Return a minimal 1-second 48kHz stereo silence WAV
    return Buffer.from(this.buildSilenceWav());
  }

  private buildSilenceWav(): ArrayBuffer {
    const numSamples = 48000 * 2; // 1 second stereo
    const dataSize = numSamples * 2;
    const buf = new ArrayBuffer(44 + dataSize);
    const v = new DataView(buf);
    const s = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    s(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); s(8, 'WAVE');
    s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 2, true); v.setUint32(24, 48000, true); v.setUint32(28, 192000, true);
    v.setUint16(32, 4, true); v.setUint16(34, 16, true);
    s(36, 'data'); v.setUint32(40, dataSize, true);
    return buf;
  }

  async disconnect(): Promise<void> {}
}
