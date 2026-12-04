import type { PipelineManager } from '../process/PipelineManager.js';

export async function handleStart(pipeline: PipelineManager): Promise<object> {
  try {
    const artifact = await pipeline.requestGeneration();
    return {
      jobId: artifact.jobId,
      status: artifact.status,
      message: 'Capturing the loop (CAPTURE_SECONDS, default 16 s + 2 s margin), then generating an AI layer that is mixed over it. Poll reanimatefm_status with this jobId.',
    };
  } catch (err) {
    return { error: (err as Error).message };
  }
}
