import { z } from 'zod';
import type { AnalogSignalFrame } from './audio.js';

export const SongGenerationPromptSchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  textPrompt: z.string().min(1, 'textPrompt must be non-empty'),
  audioClipBase64: z.string().min(1, 'audioClipBase64 must be non-empty'),
  durationSeconds: z.number().min(1).max(600),
  styleHints: z.array(z.string()).min(1, 'at least one style hint required'),
  sourceFrame: z.record(z.unknown()),
});

export type SongGenerationPrompt = z.infer<typeof SongGenerationPromptSchema>;

/** JSON served at GET /visualizer/latest (consumed by the Rust visualizer). */
export interface VisualizerFrame {
  timestampMs: number;
  rmsDb: number;
  bandEnergyLow: number;
  bandEnergyMid: number;
  bandEnergyHigh: number;
  bpmEstimate: number;
  dominantPitchHz: number;
  /** Status of the current/most recent job, or 'idle'. */
  jobStatus: string;
  jobId: string | null;
  jobMessage: string | null;
  /** Last ~100 ms of audio, 512 points in [-1, 1]. */
  waveform: number[];
  /** 'simulate' | 'real' */
  mode: string;
  /** True while audio frames are arriving from the capture source. */
  captureConnected: boolean;
  /** 0..1 progress filling the capture window (only while capturing). */
  captureProgress: number;
}
