import { spawn, type ChildProcess } from 'child_process';
import type { SongGenerationAdapter } from './SongGenerationAdapter.js';
import type { SongGenerationPrompt } from '../types/prompt.js';
import type { JobStatus } from '../types/artifact.js';

interface AceStepResponse {
  job_id: string;
  status: string;
  audio_url?: string;
}

/**
 * Adapter for ACE-Step 1.5 local REST API (localhost:8001).
 * Manages the Python `uv run acestep-api` child process automatically.
 * Implements the Believer's P1 fix: child process lifecycle management.
 */
export class AceStepAdapter implements SongGenerationAdapter {
  private process: ChildProcess | null = null;
  private baseUrl: string;
  private startCmd: string;
  private jobMap = new Map<string, AceStepResponse>();

  constructor(baseUrl: string, startCmd: string) {
    this.baseUrl = baseUrl;
    this.startCmd = startCmd;
  }

  async connect(): Promise<void> {
    // Check if already running
    if (await this.healthCheck()) {
      console.log('[AceStepAdapter] ACE-Step already running at', this.baseUrl);
      return;
    }
    console.log('[AceStepAdapter] Starting ACE-Step process:', this.startCmd);
    const [cmd, ...args] = this.startCmd.split(' ');
    this.process = spawn(cmd!, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.process.stdout?.on('data', (d: Buffer) => console.log('[ACEStep]', d.toString().trim()));
    this.process.stderr?.on('data', (d: Buffer) => console.error('[ACEStep ERR]', d.toString().trim()));

    // Wait up to 30 seconds for the server to be ready
    const start = Date.now();
    while (Date.now() - start < 30_000) {
      await new Promise((r) => setTimeout(r, 1000));
      if (await this.healthCheck()) {
        console.log('[AceStepAdapter] ACE-Step ready');
        return;
      }
    }
    throw new Error('ACE-Step failed to start within 30 seconds');
  }

  private async healthCheck(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async generate(prompt: SongGenerationPrompt): Promise<string> {
    const body = {
      prompt: prompt.textPrompt,
      audio_reference: prompt.audioClipBase64,
      duration: prompt.durationSeconds,
      tags: prompt.styleHints.join(', '),
    };
    const res = await fetch(`${this.baseUrl}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ACE-Step generate failed: ${res.status} ${await res.text()}`);
    const data = await res.json() as AceStepResponse;
    this.jobMap.set(data.job_id, data);
    return data.job_id;
  }

  async pollStatus(jobId: string): Promise<JobStatus> {
    try {
      const res = await fetch(`${this.baseUrl}/status/${jobId}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return 'failed';
      const data = await res.json() as AceStepResponse;
      this.jobMap.set(jobId, data);
      switch (data.status) {
        case 'queued': return 'queued';
        case 'processing': return 'generating';
        case 'completed': return 'ready';
        case 'failed': return 'failed';
        default: return 'generating';
      }
    } catch {
      return 'failed';
    }
  }

  async downloadResult(jobId: string): Promise<Buffer> {
    const job = this.jobMap.get(jobId);
    if (!job?.audio_url) throw new Error(`No audio URL for job ${jobId}`);
    const url = job.audio_url.startsWith('http') ? job.audio_url : `${this.baseUrl}${job.audio_url}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Download failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async disconnect(): Promise<void> {
    this.process?.kill('SIGTERM');
    this.process = null;
  }
}
