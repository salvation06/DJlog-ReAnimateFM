import * as fs from 'fs';
import type { ArtifactStore } from '../output/ArtifactStore.js';

export async function handleDownload(store: ArtifactStore, jobId: string): Promise<object> {
  const artifact = store.get(jobId);
  if (!artifact) return { error: `Job ${jobId} not found` };
  if (artifact.status !== 'ready' || !artifact.mp3Path) {
    return { error: `Job ${jobId} is not ready (status: ${artifact.status})` };
  }
  const mp3Data = await fs.promises.readFile(artifact.mp3Path);
  return {
    jobId,
    mp3Base64: mp3Data.toString('base64'),
    filename: `${jobId}.mp3`,
    sizeBytes: mp3Data.length,
  };
}
