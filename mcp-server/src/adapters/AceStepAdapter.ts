import { spawn, execFile, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import { TransientAdapterError, type SongGenerationAdapter } from './SongGenerationAdapter.js';
import type { SongGenerationPrompt } from '../types/prompt.js';
import type { JobStatus } from '../types/artifact.js';
import type { AnalogSignalFrame } from '../types/audio.js';

export interface AceStepOptions {
  baseUrl: string;
  startCmd: string;
  /** Working directory for startCmd (the acestep/ uv project). */
  cwd: string;
  apiKey: string | null;
  startTimeoutMs: number;
  jobTimeoutMs: number;
  inferenceSteps: number;
  /** text2music only: send the captured loop as the style reference (multipart ref_audio). */
  useReferenceAudio: boolean;
  /**
   * 'cover': the captured loop is the source audio (multipart src_audio) and ACE-Step
   *          re-renders it in the layer style; the output keeps the loop's timing, so it
   *          locks on top of the original. Works on the turbo model.
   * 'text2music': a new part at the loop's BPM (phase-aligned afterwards by LayerMixer).
   */
  layerMode: 'cover' | 'text2music';
  /** What the added layer should be, e.g. "hard-hitting drum beat". */
  layerPrompt: string;
  /** 0..1, cover only: how strongly the source loop conditions the layer. */
  coverStrength: number;
}

interface Envelope<T> { data: T; code: number; error: string | null }
interface QueryItem { task_id: string; status: number; result: string; progress_text?: string }
interface ResultEntry { file?: string; status?: number; error?: string | null; progress?: number; stage?: string }

/**
 * Adapter for the ACE-Step 1.5 REST API (acestep/acestep/api_server.py):
 *   POST /release_task   → { data: { task_id, status, queue_position } }
 *   POST /query_result   { task_id_list: [id] } → { data: [{ task_id, status: 0|1|2, result: "<json list>" }] }
 *                        status 0 = queued/running, 1 = succeeded, 2 = failed
 *   GET  /v1/audio?path= → audio bytes (result[].file holds this URL)
 *   GET  /health
 * Manages the `uv run acestep-api` child process when nothing is listening.
 */
export class AceStepAdapter implements SongGenerationAdapter {
  readonly engineName = 'ace-step';
  readonly pollIntervalMs = 5000;
  readonly jobTimeoutMs: number;
  private process: ChildProcess | null = null;
  private connecting: Promise<void> | null = null;
  private results = new Map<string, string>(); // task_id → audio URL

  constructor(private readonly opts: AceStepOptions) {
    this.jobTimeoutMs = opts.jobTimeoutMs;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}`, ...extra } : extra;
  }

  async connect(onProgress?: (m: string) => void): Promise<void> {
    if (!this.connecting) {
      this.connecting = this.doConnect(onProgress).finally(() => { this.connecting = null; });
    }
    return this.connecting;
  }

  private async doConnect(onProgress?: (m: string) => void): Promise<void> {
    const health = await this.healthCheck();
    if (health === 'ok') return;
    if (health === 'foreign') {
      throw new Error(`Port for ${this.opts.baseUrl} is in use by a service that is not ACE-Step. Set ACESTEP_URL to a free port (e.g. http://127.0.0.1:8011).`);
    }
    if (this.process && this.process.exitCode === null) {
      onProgress?.('Waiting for ACE-Step to finish loading…');
    } else {
      this.spawnServer();
      onProgress?.('Starting ACE-Step (first start loads multi-GB models; this can take minutes)…');
    }

    const started = Date.now();
    while (Date.now() - started < this.opts.startTimeoutMs) {
      await new Promise((r) => setTimeout(r, 2000));
      if (this.process && this.process.exitCode !== null) {
        throw new Error(`ACE-Step process exited with code ${this.process.exitCode} — see server stderr`);
      }
      if ((await this.healthCheck()) === 'ok') {
        console.error(`[AceStepAdapter] ACE-Step ready after ${Math.round((Date.now() - started) / 1000)} s`);
        return;
      }
      onProgress?.(`Starting ACE-Step… ${Math.round((Date.now() - started) / 1000)} s`);
    }
    throw new Error(`ACE-Step did not become healthy within ${Math.round(this.opts.startTimeoutMs / 1000)} s`);
  }

  private spawnServer(): void {
    const url = new URL(this.opts.baseUrl);
    const [cmd, ...args] = this.opts.startCmd.match(/"[^"]*"|\S+/g)!.map((s) => s.replace(/^"|"$/g, ''));
    if (!fs.existsSync(this.opts.cwd)) throw new Error(`ACESTEP_DIR not found: ${this.opts.cwd}`);
    args.push('--host', url.hostname, '--port', url.port || '8001');
    console.error(`[AceStepAdapter] Spawning: ${cmd} ${args.join(' ')} (cwd ${this.opts.cwd})`);
    const child = spawn(cmd!, args, {
      cwd: this.opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ACESTEP_INIT_LLM: process.env['ACESTEP_INIT_LLM'] ?? 'false', // LM not needed for text2music; saves RAM
        ACESTEP_NO_INIT: process.env['ACESTEP_NO_INIT'] ?? 'false', // load models at boot so /health means "ready"
        PYTHONUNBUFFERED: '1',
      },
      windowsHide: true,
    });
    // NEVER write child output to our stdout — stdout is the MCP JSON-RPC channel.
    child.stdout?.on('data', (d: Buffer) => console.error('[ACEStep]', d.toString().trimEnd()));
    child.stderr?.on('data', (d: Buffer) => console.error('[ACEStep]', d.toString().trimEnd()));
    child.on('error', (err) => console.error('[AceStepAdapter] Failed to spawn ACE-Step:', err.message));
    child.on('exit', (code) => console.error(`[AceStepAdapter] ACE-Step exited (code ${code})`));
    this.process = child;
  }

  /** 'ok' = ACE-Step healthy, 'down' = nothing listening, 'foreign' = something else on the port. */
  private async healthCheck(): Promise<'ok' | 'down' | 'foreign'> {
    try {
      const res = await fetch(`${this.opts.baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return res.status === 404 ? 'foreign' : 'down';
      // ACE-Step: { data: { status: "ok", service: "ACE-Step API", ... }, code, error }
      const body = (await res.json().catch(() => null)) as Envelope<{ status?: string; service?: string }> | null;
      if (body?.data?.service !== 'ACE-Step API') return 'foreign';
      return body.data.status === 'ok' ? 'ok' : 'down';
    } catch {
      return 'down';
    }
  }

  async generate(prompt: SongGenerationPrompt): Promise<string> {
    const frame = prompt.sourceFrame as unknown as AnalogSignalFrame;
    const caption = [
      this.opts.layerPrompt,
      ...prompt.styleHints.filter((h) => !h.startsWith('melodic reference')),
      'instrumental',
    ].filter(Boolean).join(', ');
    const cover = this.opts.layerMode === 'cover';
    const form = new FormData();
    form.set('prompt', caption);
    form.set('lyrics', '[Instrumental]');
    form.set('task_type', cover ? 'cover' : 'text2music');
    form.set('audio_duration', String(prompt.durationSeconds));
    form.set('inference_steps', String(this.opts.inferenceSteps));
    form.set('batch_size', '1'); // omitted → ACE-Step renders 2 songs (2x time)
    form.set('thinking', 'false');
    form.set('use_cot_caption', 'false');
    form.set('use_cot_language', 'false');
    form.set('audio_format', 'wav');
    if (frame?.bpmEstimate >= 60) form.set('bpm', String(Math.round(frame.bpmEstimate)));
    const wav = Buffer.from(prompt.audioClipBase64, 'base64');
    if (cover) {
      form.set('src_audio', new Blob([wav], { type: 'audio/wav' }), 'reanimate-loop.wav');
      form.set('audio_cover_strength', String(this.opts.coverStrength));
    } else if (this.opts.useReferenceAudio) {
      form.set('ref_audio', new Blob([wav], { type: 'audio/wav' }), 'reanimate-loop.wav');
    }

    const res = await fetch(`${this.opts.baseUrl}/release_task`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ACE-Step /release_task failed: ${res.status} ${text.slice(0, 300)}`);
    const env = JSON.parse(text) as Envelope<{ task_id: string }>;
    if (!env.data?.task_id) throw new Error(`ACE-Step /release_task returned no task_id: ${text.slice(0, 300)}`);
    console.error(`[AceStepAdapter] Submitted ${cover ? 'cover' : 'text2music'} task ${env.data.task_id} (${prompt.durationSeconds} s) — "${caption}"`);
    return env.data.task_id;
  }

  async pollStatus(taskId: string): Promise<JobStatus> {
    let res: Response;
    try {
      res = await fetch(`${this.opts.baseUrl}/query_result`, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ task_id_list: [taskId] }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new TransientAdapterError(`query_result unreachable: ${(err as Error).message}`);
    }
    if (res.status >= 500) throw new TransientAdapterError(`query_result HTTP ${res.status}`);
    if (!res.ok) throw new Error(`query_result HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const env = (await res.json()) as Envelope<QueryItem[]>;
    const item = env.data?.find((d) => d.task_id === taskId);
    if (!item) return 'queued';
    let entries: ResultEntry[] = [];
    try { entries = JSON.parse(item.result || '[]') as ResultEntry[]; } catch { /* still running */ }
    switch (item.status) {
      case 1: {
        const file = entries.find((e) => e.file)?.file;
        if (!file) throw new Error('ACE-Step reported success but returned no audio file');
        this.results.set(taskId, file);
        return 'ready';
      }
      case 2:
        throw new Error(`ACE-Step generation failed: ${entries[0]?.error ?? item.progress_text ?? 'unknown error'}`);
      default:
        return entries[0]?.stage === 'queued' ? 'queued' : 'generating';
    }
  }

  async downloadResult(taskId: string): Promise<Buffer> {
    const file = this.results.get(taskId);
    if (!file) throw new Error(`No audio URL for task ${taskId}`);
    const url = /^https?:/.test(file)
      ? file
      : file.startsWith('/')
        ? `${this.opts.baseUrl}${file}`
        : `${this.opts.baseUrl}/v1/audio?path=${encodeURIComponent(file)}`;
    const res = await fetch(url, { headers: this.headers(), signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`ACE-Step audio download failed: ${res.status}`);
    this.results.delete(taskId);
    return Buffer.from(await res.arrayBuffer());
  }

  async disconnect(): Promise<void> {
    const child = this.process;
    this.process = null;
    if (!child || child.exitCode !== null || !child.pid) return;
    if (process.platform === 'win32') {
      // Kill the whole tree (uv → python); SIGTERM would orphan the Python child.
      await new Promise<void>((r) => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => r()));
    } else {
      child.kill('SIGTERM');
    }
  }
}
