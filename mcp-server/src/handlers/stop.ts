import type { PipelineManager } from '../process/PipelineManager.js';

/** Cancels the in-flight capture/generation. The generator service (ACE-Step) stays warm. */
export async function handleStop(pipeline: PipelineManager): Promise<object> {
  const jobId = pipeline.cancel();
  return { stopped: true, cancelledJobId: jobId };
}
