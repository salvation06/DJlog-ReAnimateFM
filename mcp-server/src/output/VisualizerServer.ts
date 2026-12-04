import * as http from 'http';
import * as fs from 'fs';
import type { PipelineManager } from '../process/PipelineManager.js';
import type { ArtifactStore } from './ArtifactStore.js';
import type { VisualizerFrame } from '../types/prompt.js';

/**
 * Local HTTP feed for the Rust visualizer (127.0.0.1 only).
 *   GET  /visualizer/latest     → VisualizerFrame
 *   GET  /visualizer/artifacts  → artifact summaries (newest first)
 *   GET  /artifacts/{jobId}.mp3 → the MP3
 *   POST /control/start | /control/stop | /control/clear-failed  (requires header X-ReAnimate: 1)
 *   DELETE /artifacts/{jobId}   (requires header X-ReAnimate: 1) → removes MP3, sidecar, stems
 *   GET  /health
 * Control routes demand a custom header so a browser page cannot trigger them
 * cross-origin (it would need a CORS preflight, which we never grant).
 */
export class VisualizerServer {
  private server: http.Server | null = null;

  constructor(
    private readonly pipeline: PipelineManager,
    private readonly store: ArtifactStore,
    private readonly mode: string,
  ) {}

  latestFrame(): VisualizerFrame {
    const live = this.pipeline.live.latest;
    const busy = this.pipeline.busyJobId;
    const job = busy ? this.store.get(busy) : this.store.latest();
    return {
      timestampMs: live.timestampMs || Date.now(),
      rmsDb: live.rmsDb,
      bandEnergyLow: live.bandEnergyLow,
      bandEnergyMid: live.bandEnergyMid,
      bandEnergyHigh: live.bandEnergyHigh,
      bpmEstimate: live.bpmEstimate,
      dominantPitchHz: live.dominantPitchHz,
      jobStatus: job?.status ?? 'idle',
      jobId: job?.jobId ?? null,
      jobMessage: job?.message ?? null,
      waveform: live.waveform,
      mode: this.mode,
      captureConnected: this.pipeline.captureConnected,
      captureProgress: this.pipeline.captureProgress,
    };
  }

  async listen(port: number): Promise<boolean> {
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((err) => this.json(res, 500, { error: String(err) }));
    });
    return new Promise((resolve) => {
      server.once('error', (err: NodeJS.ErrnoException) => {
        console.error(`[VisualizerServer] Could not listen on 127.0.0.1:${port} (${err.code}) — visualizer feed disabled for this process`);
        resolve(false);
      });
      server.listen(port, '127.0.0.1', () => {
        this.server = server;
        console.error(`[VisualizerServer] Feed at http://127.0.0.1:${port}/visualizer/latest`);
        resolve(true);
      });
    });
  }

  close(): void {
    this.server?.close();
    this.server = null;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/health') return this.json(res, 200, { ok: true, mode: this.mode });
    if (req.method === 'GET' && p === '/visualizer/latest') return this.json(res, 200, this.latestFrame());
    if (req.method === 'GET' && p === '/visualizer/artifacts') {
      const list = this.store.list(200).map((a) => ({
        jobId: a.jobId,
        status: a.status,
        mp3Path: a.mp3Path,
        createdAt: a.createdAt,
        createdLabel: new Date(a.createdAt).toLocaleString('en-US', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
        loopSeconds: a.loopSeconds ?? null,
        loopBars: a.loopBars ?? null,
        stemOriginal: a.stems?.original ?? null,
        stemLayer: a.stems?.layer ?? null,
        durationSeconds: a.durationSeconds,
        engine: a.engine,
        bpm: a.features?.bpmEstimate ?? null,
        message: a.message,
      }));
      return this.json(res, 200, list);
    }
    const mp3 = /^\/artifacts\/([0-9a-f-]{36})\.mp3$/.exec(p);
    if (req.method === 'GET' && mp3) {
      const a = this.store.get(mp3[1]!);
      if (!a?.mp3Path || a.status !== 'ready' || !fs.existsSync(a.mp3Path)) return this.json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': fs.statSync(a.mp3Path).size });
      fs.createReadStream(a.mp3Path).pipe(res);
      return;
    }
    const del = /^\/artifacts\/([0-9a-f-]{36})$/.exec(p);
    if (req.method === 'DELETE' && del) {
      if (req.headers['x-reanimate'] !== '1') return this.json(res, 403, { error: 'missing X-ReAnimate header' });
      const id = del[1]!;
      if (id === this.pipeline.busyJobId) return this.json(res, 409, { error: 'Job is still running — stop it first' });
      return (await this.store.delete(id))
        ? this.json(res, 200, { deleted: id })
        : this.json(res, 404, { error: 'not found or still running' });
    }
    if (req.method === 'POST' && p === '/control/clear-failed') {
      if (req.headers['x-reanimate'] !== '1') return this.json(res, 403, { error: 'missing X-ReAnimate header' });
      const failed = this.store.list(10_000).filter((a) => a.status === 'failed' && a.jobId !== this.pipeline.busyJobId);
      for (const a of failed) await this.store.delete(a.jobId);
      return this.json(res, 200, { deleted: failed.length });
    }
    if (req.method === 'POST' && (p === '/control/start' || p === '/control/stop')) {
      if (req.headers['x-reanimate'] !== '1') return this.json(res, 403, { error: 'missing X-ReAnimate header' });
      if (p === '/control/stop') return this.json(res, 200, { stopped: true, jobId: this.pipeline.cancel() });
      try {
        const a = await this.pipeline.requestGeneration();
        return this.json(res, 200, { jobId: a.jobId, status: a.status });
      } catch (err) {
        return this.json(res, 409, { error: (err as Error).message });
      }
    }
    this.json(res, 404, { error: 'not found' });
  }

  private json(res: http.ServerResponse, code: number, body: unknown): void {
    const s = JSON.stringify(body);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(s);
  }
}
