import type { ArtifactStore } from '../output/ArtifactStore.js';

export function handleStatus(store: ArtifactStore, jobId: string): object {
  const artifact = store.get(jobId);
  if (!artifact) return { error: `Job ${jobId} not found` };
  return artifact;
}
