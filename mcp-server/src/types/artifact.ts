export type JobStatus = 'queued' | 'generating' | 'ready' | 'failed';

export interface AudioTrackArtifact {
  jobId: string;
  status: JobStatus;
  promptId: string;
  mp3Path: string | null;
  mp3SizeBytes: number | null;
  durationSeconds: number | null;
  createdAt: string;
  completedAt: string | null;
  aceStepGenerationId: string | null;
  error: string | null;
}
