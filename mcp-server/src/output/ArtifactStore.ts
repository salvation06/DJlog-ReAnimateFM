import * as fs from 'fs';
import * as path from 'path';
import type { AudioTrackArtifact, JobStatus } from '../types/artifact.js';

export class ArtifactStore {
  private artifacts = new Map<string, AudioTrackArtifact>();

  constructor(private readonly outputDir: string) {}

  async init(): Promise<void> {
    await fs.promises.mkdir(this.outputDir, { recursive: true });
  }

  create(jobId: string, promptId: string): AudioTrackArtifact {
    const artifact: AudioTrackArtifact = {
      jobId,
      status: 'queued',
      promptId,
      mp3Path: null,
      mp3SizeBytes: null,
      durationSeconds: null,
      createdAt: new Date().toISOString(),
      completedAt: null,
      aceStepGenerationId: null,
      error: null,
    };
    this.artifacts.set(jobId, artifact);
    return artifact;
  }

  update(jobId: string, patch: Partial<AudioTrackArtifact>): AudioTrackArtifact | null {
    const existing = this.artifacts.get(jobId);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    this.artifacts.set(jobId, updated);
    return updated;
  }

  get(jobId: string): AudioTrackArtifact | null {
    return this.artifacts.get(jobId) ?? null;
  }

  list(limit = 20): AudioTrackArtifact[] {
    return [...this.artifacts.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  mp3PathFor(jobId: string): string {
    return path.join(this.outputDir, `${jobId}.mp3`);
  }

  updateStatus(jobId: string, status: JobStatus): void {
    this.update(jobId, { status });
  }
}
