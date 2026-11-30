import type { PipelineManager } from '../process/PipelineManager.js';
import type { SongGenerationAdapter } from '../adapters/SongGenerationAdapter.js';

export async function handleStop(
  pipeline: PipelineManager,
  adapter: SongGenerationAdapter,
): Promise<object> {
  pipeline.stop();
  await adapter.disconnect();
  return { stopped: true };
}
