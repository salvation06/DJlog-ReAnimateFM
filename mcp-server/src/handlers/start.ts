import type { PipelineManager } from '../process/PipelineManager.js';
import type { ArtifactStore } from '../output/ArtifactStore.js';
import type { SongGenerationAdapter } from '../adapters/SongGenerationAdapter.js';

export async function handleStart(
  pipeline: PipelineManager,
  store: ArtifactStore,
  adapter: SongGenerationAdapter,
): Promise<object> {
  await adapter.connect();
  await store.init();
  // Start non-blocking — return queued status immediately
  pipeline.start().catch((err) => console.error('[Start] Pipeline error:', err));
  return { status: 'queued', message: 'Pipeline started. Use reanimatefm/status to poll.' };
}
