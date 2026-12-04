import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MockPipeReader } from '../src/features/MockPipeReader.js';
import { RealFeatureExtractor } from '../src/features/RealFeatureExtractor.js';
import { FrameBuffer } from '../src/features/FrameBuffer.js';
import { MockSongGenerationAdapter, renderTrack } from '../src/adapters/MockSongGenerationAdapter.js';
import { FfmpegMp3Encoder } from '../src/output/FfmpegMp3Encoder.js';
import { ArtifactStore } from '../src/output/ArtifactStore.js';
import { JobRunner } from '../src/output/JobRunner.js';
import { VisualizerServer } from '../src/output/VisualizerServer.js';
import { PipelineManager } from '../src/process/PipelineManager.js';

jest.setTimeout(90_000);

describe('simulate pipeline end to end', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reanimatefm-e2e-'));
  const store = new ArtifactStore(outDir);
  const runner = new JobRunner(new MockSongGenerationAdapter(), new FfmpegMp3Encoder(), store, new RealFeatureExtractor(),
    { captureSeconds: 4, songSeconds: 8, originalGain: 1, layerGain: 0.8, introLoops: 1 }); // short: jest's VM runs hot loops ~20x slower than node
  const pipeline = new PipelineManager(new MockPipeReader(120), new FrameBuffer(4, 48000), runner, store, 15_000, 4);
  const viz = new VisualizerServer(pipeline, store, 'simulate');
  const port = 47000 + (process.pid % 1000);

  afterAll(async () => {
    viz.close();
    await pipeline.stopMonitor();
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  it('renderTrack produces a 30 s stereo WAV', () => {
    const wav = renderTrack({ bpmEstimate: 120, dominantPitchHz: 440 }, 30);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect((wav.length - 44) / (48000 * 4)).toBeCloseTo(30, 3);
  });

  it('capture → features → synth → 320 kbps MP3, visible over the HTTP feed', async () => {
    expect(await viz.listen(port)).toBe(true);
    const started = await pipeline.requestGeneration();
    expect(started.status).toBe('capturing');
    await expect(pipeline.requestGeneration()).rejects.toThrow(/already in progress/);

    const statuses = new Set<string>();
    let a = store.get(started.jobId)!;
    const until = Date.now() + 60_000;
    while (a.status !== 'ready' && a.status !== 'failed' && Date.now() < until) {
      statuses.add(a.status);
      await new Promise((r) => setTimeout(r, 200));
      a = store.get(started.jobId)!;
    }
    expect(a.error).toBeNull();
    expect(a.status).toBe('ready');
    expect([...statuses]).toEqual(expect.arrayContaining(['capturing', 'generating']));
    expect(a.engine).toBe('simulate-synth');
    expect(a.durationSeconds).toBeCloseTo(8, 0);
    // Overlay: the original loop and the AI layer are kept as stems next to the song.
    expect(a.loopBars).toBe(2);
    expect(a.loopSeconds).toBeCloseTo(4, 1);
    expect(fs.existsSync(a.stems!.original!)).toBe(true);
    expect(fs.existsSync(a.stems!.layer!)).toBe(true);
    expect(Math.abs(a.features!.bpmEstimate - 120)).toBeLessThanOrEqual(3);
    const mp3 = fs.readFileSync(a.mp3Path!);
    expect(mp3.length).toBeGreaterThan(300_000); // 8 s @ 320 kbps ≈ 320 KB
    expect(fs.existsSync(path.join(outDir, `${a.jobId}.json`))).toBe(true);

    const latest = (await (await fetch(`http://127.0.0.1:${port}/visualizer/latest`)).json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(latest).toMatchObject({ mode: 'simulate', captureConnected: true, jobStatus: 'ready', jobId: a.jobId });
    expect(latest.waveform).toHaveLength(512);
    expect(latest.rmsDb).toBeGreaterThan(-40);
    const arts = (await (await fetch(`http://127.0.0.1:${port}/visualizer/artifacts`)).json()) as Record<string, unknown>[];
    expect(arts[0]).toMatchObject({ jobId: a.jobId, status: 'ready', durationSeconds: a.durationSeconds });
    const forbidden = await fetch(`http://127.0.0.1:${port}/control/start`, { method: 'POST' });
    expect(forbidden.status).toBe(403);
    const audio = await fetch(`http://127.0.0.1:${port}/artifacts/${a.jobId}.mp3`);
    expect(audio.headers.get('content-type')).toBe('audio/mpeg');
  });

  it('stop cancels a capture and frees the pipeline', async () => {
    const a = await pipeline.requestGeneration();
    expect(pipeline.cancel()).toBe(a.jobId);
    expect(store.get(a.jobId)!.status).toBe('failed');
    expect(pipeline.busyJobId).toBeNull();
  });
});
