import * as fs from 'fs';
import * as path from 'path';
import type { AudioTrackArtifact, JobStatus } from '../types/artifact.js';

/**
 * In-memory artifact index with a JSON sidecar ({jobId}.json) next to each MP3,
 * so the artifact list survives server restarts.
 */
export class ArtifactStore {
  private artifacts = new Map<string, AudioTrackArtifact>();
  private initialized = false;

  constructor(private readonly outputDir: string) {}

  get dir(): string { return this.outputDir; }

  async init(): Promise<void> {
    if (this.initialized) return;
    await fs.promises.mkdir(this.outputDir, { recursive: true });
    for (const name of await fs.promises.readdir(this.outputDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const a = JSON.parse(await fs.promises.readFile(path.join(this.outputDir, name), 'utf8')) as AudioTrackArtifact;
        if (a.status !== 'ready' && a.status !== 'failed') {
          a.status = 'failed';
          a.error = a.error ?? 'Interrupted by server restart';
        }
        if (a.jobId && !this.artifacts.has(a.jobId)) this.artifacts.set(a.jobId, a);
      } catch { /* ignore unreadable sidecar */ }
    }
    this.initialized = true;
  }

  create(jobId: string, init: Partial<AudioTrackArtifact> = {}): AudioTrackArtifact {
    const artifact: AudioTrackArtifact = {
      jobId,
      status: 'capturing',
      promptId: null,
      mp3Path: null,
      mp3SizeBytes: null,
      durationSeconds: null,
      createdAt: new Date().toISOString(),
      completedAt: null,
      aceStepGenerationId: null,
      error: null,
      engine: null,
      message: null,
      textPrompt: null,
      styleHints: null,
      features: null,
      ...init,
    };
    this.artifacts.set(jobId, artifact);
    return artifact;
  }

  update(jobId: string, patch: Partial<AudioTrackArtifact>): AudioTrackArtifact | null {
    const existing = this.artifacts.get(jobId);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    this.artifacts.set(jobId, updated);
    if (updated.status === 'ready' || updated.status === 'failed') this.persist(updated);
    return updated;
  }

  get(jobId: string): AudioTrackArtifact | null {
    return this.artifacts.get(jobId) ?? null;
  }

  latest(): AudioTrackArtifact | null {
    return this.list(1)[0] ?? null;
  }

  list(limit = 20): AudioTrackArtifact[] {
    return [...this.artifacts.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  mp3PathFor(jobId: string): string {
    return path.join(this.outputDir, `${jobId}.mp3`);
  }

  /** WAV stem next to the MP3: {jobId}.original.wav / {jobId}.layer.wav */
  stemPathFor(jobId: string, stem: 'original' | 'layer'): string {
    return path.join(this.outputDir, `${jobId}.${stem}.wav`);
  }

  /**
   * Delete a finished (ready/failed) job: index entry, MP3, JSON sidecar and WAV stems.
   * Returns false when the job doesn't exist or is still in progress.
   */
  async delete(jobId: string): Promise<boolean> {
    const a = this.artifacts.get(jobId);
    if (!a || (a.status !== 'ready' && a.status !== 'failed')) return false;
    this.artifacts.delete(jobId);
    const files = [
      this.mp3PathFor(jobId),
      path.join(this.outputDir, `${jobId}.json`),
      this.stemPathFor(jobId, 'original'),
      this.stemPathFor(jobId, 'layer'),
    ];
    await Promise.all(files.map((f) => fs.promises.rm(f, { force: true }).catch(() => {})));
    return true;
  }

  updateStatus(jobId: string, status: JobStatus, message?: string): void {
    this.update(jobId, message === undefined ? { status } : { status, message });
  }

  private persist(a: AudioTrackArtifact): void {
    fs.promises
      .mkdir(this.outputDir, { recursive: true })
      .then(() => fs.promises.writeFile(path.join(this.outputDir, `${a.jobId}.json`), JSON.stringify(a, null, 2)))
      .catch((err) => console.error('[ArtifactStore] Failed to persist sidecar:', err));
  }
}
