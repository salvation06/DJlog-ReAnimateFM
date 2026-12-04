import type { SongGenerationPrompt } from '../types/prompt.js';
import type { JobStatus } from '../types/artifact.js';

export interface SongGenerationAdapter {
  /** Short engine name recorded on artifacts, e.g. 'ace-step' or 'simulate-synth'. */
  readonly engineName: string;
  /** How often JobRunner should poll pollStatus(). */
  readonly pollIntervalMs: number;
  /** Max time a single job may take before JobRunner fails it. */
  readonly jobTimeoutMs: number;
  /** Submit a generation job. Returns the adapter-internal jobId. */
  generate(prompt: SongGenerationPrompt): Promise<string>;
  /**
   * Poll the current status of a job. Throw TransientAdapterError for
   * recoverable problems (network blip); JobRunner retries a few times.
   */
  pollStatus(jobId: string): Promise<JobStatus>;
  /** Download the raw audio bytes (any ffmpeg-readable format) for a completed job. */
  downloadResult(jobId: string): Promise<Buffer>;
  /** Start the underlying service if needed (e.g. spawn ACE-Step). May take minutes. */
  connect(onProgress?: (message: string) => void): Promise<void>;
  /** Gracefully shut down. */
  disconnect(): Promise<void>;
}

export class TransientAdapterError extends Error {}
