/** capturing = recording CAPTURE_SECONDS (+2 s margin) of fresh audio from the capture source. */
export type JobStatus = 'capturing' | 'queued' | 'generating' | 'ready' | 'failed';

export interface AudioTrackArtifact {
  jobId: string;
  status: JobStatus;
  promptId: string | null;
  mp3Path: string | null;
  mp3SizeBytes: number | null;
  durationSeconds: number | null;
  createdAt: string;
  completedAt: string | null;
  aceStepGenerationId: string | null;
  error: string | null;
  /** Which generator produced the audio: 'simulate-synth' (procedural, not AI) or 'ace-step'. */
  engine: string | null;
  /** Human-readable progress line for UIs. */
  message: string | null;
  textPrompt: string | null;
  styleHints: string[] | null;
  /** Loop cut from the capture (whole bars when the tempo is known). */
  loopSeconds?: number | null;
  loopBars?: number | null;
  /** How far the AI layer was shifted to lock to the loop's beat. */
  layerOffsetMs?: number | null;
  /** WAV stems: the original analog loop and the AI layer (beat-aligned, loop length). */
  stems?: { original: string | null; layer: string | null } | null;
  /** Feature snapshot the prompt was built from. */
  features: {
    rmsDb: number;
    bpmEstimate: number;
    dominantPitchHz: number;
    bandEnergyLow: number;
    bandEnergyMid: number;
    bandEnergyHigh: number;
  } | null;
}
