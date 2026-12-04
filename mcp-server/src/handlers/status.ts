import type { ArtifactStore } from '../output/ArtifactStore.js';

/** Status of a job; without a jobId, the most recent job. */
export function handleStatus(store: ArtifactStore, jobId?: string): object {
  const artifact = jobId ? store.get(jobId) : store.latest();
  if (!artifact) return { error: jobId ? `Job ${jobId} not found` : 'No jobs yet' };
  return artifact;
}
