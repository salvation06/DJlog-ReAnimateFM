import type { SongGenerationPrompt } from '../types/prompt.js';
import type { JobStatus } from '../types/artifact.js';

export interface SongGenerationAdapter {
  /** Submit a generation job. Returns the adapter-internal jobId. */
  generate(prompt: SongGenerationPrompt): Promise<string>;
  /** Poll the current status of a job. */
  pollStatus(jobId: string): Promise<JobStatus>;
  /** Download the raw audio bytes for a completed job. */
  downloadResult(jobId: string): Promise<Buffer>;
  /** Start the underlying service if needed (e.g. spawn ACE-Step process). */
  connect(): Promise<void>;
  /** Gracefully shut down. */
  disconnect(): Promise<void>;
}
