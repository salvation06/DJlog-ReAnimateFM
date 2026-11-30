import { z } from 'zod';
import type { AnalogSignalFrame } from './audio.js';

export const SongGenerationPromptSchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  textPrompt: z.string().min(1, 'textPrompt must be non-empty'),
  audioClipBase64: z.string().min(1, 'audioClipBase64 must be non-empty'),
  durationSeconds: z.number().min(10).max(600),
  styleHints: z.array(z.string()).min(1, 'at least one style hint required'),
  sourceFrame: z.record(z.unknown()),
});

export type SongGenerationPrompt = z.infer<typeof SongGenerationPromptSchema>;

export interface VisualizerFrame {
  timestampMs: number;
  rmsDb: number;
  bandEnergyLow: number;
  bandEnergyMid: number;
  bandEnergyHigh: number;
  bpmEstimate: number;
  jobStatus: string;
}
