import { loadConfig } from '../config.js';
import { MockPipeReader } from '../features/MockPipeReader.js';
import { RealPipeReader } from '../features/RealPipeReader.js';
import { MockFeatureExtractor } from '../features/MockFeatureExtractor.js';
import { RealFeatureExtractor } from '../features/RealFeatureExtractor.js';
import { MockSongGenerationAdapter } from '../adapters/MockSongGenerationAdapter.js';
import { AceStepAdapter } from '../adapters/AceStepAdapter.js';
import { FfmpegMp3Encoder } from '../output/FfmpegMp3Encoder.js';
import { ArtifactStore } from '../output/ArtifactStore.js';
import { FrameBuffer } from '../features/FrameBuffer.js';
import { JobRunner } from '../output/JobRunner.js';
import { PipelineManager } from './PipelineManager.js';

export function createServices() {
  const config = loadConfig();
  const isSimulate = config.mode === 'simulate';

  console.log(`[ServiceFactory] Mode: ${config.mode}`);

  const reader = isSimulate
    ? new MockPipeReader()
    : new RealPipeReader(config.pipePath);

  const extractor = isSimulate
    ? new MockFeatureExtractor()
    : new RealFeatureExtractor();

  const adapter = isSimulate
    ? new MockSongGenerationAdapter()
    : new AceStepAdapter(config.aceStepBaseUrl, config.aceStepStartCmd);

  const encoder = new FfmpegMp3Encoder();
  const store = new ArtifactStore(config.outputDir);
  const frameBuffer = new FrameBuffer(config.frameBufferSeconds, config.sampleRate);
  const runner = new JobRunner(adapter, encoder, store, extractor, frameBuffer);
  const pipeline = new PipelineManager(reader, frameBuffer, runner);

  return { config, reader, extractor, adapter, encoder, store, frameBuffer, runner, pipeline };
}
