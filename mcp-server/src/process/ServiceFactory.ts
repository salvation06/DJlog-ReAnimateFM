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
import { VisualizerServer } from '../output/VisualizerServer.js';
import { PipelineManager } from './PipelineManager.js';

/**
 * Wires real vs mock implementations.
 *   simulate: synthetic test signal (MockPipeReader) → REAL feature extraction →
 *             procedural synth (MockSongGenerationAdapter, not AI) → MP3
 *   real:     named pipe from the CLAP plugin / reanimate-feed → REAL features →
 *             ACE-Step 1.5 → MP3
 * Optional overrides: REANIMATEFM_MOCK_FEATURES=true, REANIMATEFM_GENERATOR=acestep|mock.
 */
export function createServices() {
  const config = loadConfig();
  const isSimulate = config.mode === 'simulate';
  const generator = process.env['REANIMATEFM_GENERATOR'] ?? (isSimulate ? 'mock' : 'acestep');

  console.error(`[ServiceFactory] Mode: ${config.mode} · generator: ${generator} · output: ${config.outputDir}`);
  console.error(`[ServiceFactory] Overlay: ${config.captureSeconds} s loop + ${config.layerMode} layer ("${config.layerPrompt}") → ${config.songSeconds} s song · tempo ${config.loopBpm ? `${config.loopBpm} BPM (LOOP_BPM)` : 'detected'}`);

  const reader = isSimulate ? new MockPipeReader() : new RealPipeReader(config.pipePath);
  const extractor = process.env['REANIMATEFM_MOCK_FEATURES'] === 'true' ? new MockFeatureExtractor() : new RealFeatureExtractor();
  const adapter = generator === 'mock'
    ? new MockSongGenerationAdapter()
    : new AceStepAdapter({
        baseUrl: config.aceStepBaseUrl,
        startCmd: config.aceStepStartCmd,
        cwd: config.aceStepDir,
        apiKey: config.aceStepApiKey,
        startTimeoutMs: config.aceStepStartTimeoutMs,
        jobTimeoutMs: config.aceStepJobTimeoutMs,
        inferenceSteps: config.aceStepInferenceSteps,
        useReferenceAudio: config.aceStepUseReference,
        layerMode: config.layerMode,
        layerPrompt: config.layerPrompt,
        coverStrength: config.coverStrength,
      });

  const encoder = new FfmpegMp3Encoder();
  const store = new ArtifactStore(config.outputDir);
  const frameBuffer = new FrameBuffer(config.frameBufferSeconds, config.sampleRate);
  const runner = new JobRunner(adapter, encoder, store, extractor, {
    captureSeconds: config.captureSeconds,
    songSeconds: config.songSeconds,
    originalGain: config.originalGain,
    layerGain: config.layerGain,
    introLoops: Math.round(config.introLoops),
    loopBpm: config.loopBpm,
  }, config.sampleRate);
  const pipeline = new PipelineManager(reader, frameBuffer, runner, store, config.captureTimeoutMs, config.frameBufferSeconds);
  const visualizer = new VisualizerServer(pipeline, store, config.mode);

  /** Start background services: artifact index, audio monitor, visualizer feed. */
  async function startBackground(): Promise<void> {
    await store.init();
    await visualizer.listen(config.visualizerPort);
    try {
      await pipeline.startMonitor();
    } catch (err) {
      console.error(`[ServiceFactory] Audio monitor not started: ${(err as Error).message}`);
    }
  }

  async function shutdown(): Promise<void> {
    pipeline.cancel();
    visualizer.close();
    await pipeline.stopMonitor().catch(() => {});
    await adapter.disconnect().catch(() => {});
  }

  return { config, reader, extractor, adapter, encoder, store, frameBuffer, runner, pipeline, visualizer, startBackground, shutdown };
}
