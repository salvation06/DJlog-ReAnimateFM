import type { SongGenerationAdapter } from './SongGenerationAdapter.js';
import type { SongGenerationPrompt } from '../types/prompt.js';
import type { JobStatus } from '../types/artifact.js';
import type { AnalogSignalFrame } from '../types/audio.js';

const SR = 48000;

interface MockJob { status: JobStatus; wav: Buffer | null }

/**
 * Simulate-mode generator. NOT AI: a deterministic procedural synthesizer that
 * renders a real 30 s stereo track whose tempo, key and mix follow the features
 * extracted from the captured audio (BPM → tempo, pitch → key, band energy →
 * kick/bass/hat levels). Lets the full pipeline run with no GPU or model.
 */
export class MockSongGenerationAdapter implements SongGenerationAdapter {
  readonly engineName = 'simulate-synth';
  readonly pollIntervalMs = 500;
  readonly jobTimeoutMs = 2 * 60 * 1000;
  private jobs = new Map<string, MockJob>();

  async connect(): Promise<void> {
    console.error('[MockSongGenerationAdapter] Simulate mode: procedural synth, no external service');
  }

  async generate(prompt: SongGenerationPrompt): Promise<string> {
    const jobId = `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const job: MockJob = { status: 'queued', wav: null };
    this.jobs.set(jobId, job);
    const frame = prompt.sourceFrame as unknown as AnalogSignalFrame;
    console.error(`[MockAdapter] Job ${jobId}: "${prompt.textPrompt.slice(0, 80)}..."`);
    // Stage transitions so UIs can show queued → generating → ready.
    setTimeout(() => {
      job.status = 'generating';
      setTimeout(() => {
        try {
          job.wav = renderTrack(frame, prompt.durationSeconds);
          job.status = 'ready';
        } catch (err) {
          console.error('[MockAdapter] Render failed:', err);
          job.status = 'failed';
        }
      }, 1500);
    }, 500);
    return jobId;
  }

  async pollStatus(jobId: string): Promise<JobStatus> {
    return this.jobs.get(jobId)?.status ?? 'failed';
  }

  async downloadResult(jobId: string): Promise<Buffer> {
    const job = this.jobs.get(jobId);
    if (!job?.wav) throw new Error(`No audio for job ${jobId}`);
    this.jobs.delete(jobId);
    return job.wav;
  }

  async disconnect(): Promise<void> {}
}

/** Render a stereo 16-bit WAV. Exported for tests. */
export function renderTrack(frame: Partial<AnalogSignalFrame> | undefined, seconds = 30): Buffer {
  const bpm = frame?.bpmEstimate && frame.bpmEstimate >= 60 ? frame.bpmEstimate : 100;
  const low = frame?.bandEnergyLow ?? 0.5;
  const high = frame?.bandEnergyHigh ?? 0.2;
  const level = frame?.rmsDb ?? -18;
  // Key: fold the detected pitch into the A1–A2 bass octave (55–110 Hz).
  let root = frame?.dominantPitchHz && frame.dominantPitchHz > 20 ? frame.dominantPitchHz : 55;
  while (root >= 110) root /= 2;
  while (root < 55) root *= 2;

  const n = Math.floor(seconds * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const beat = (60 / bpm) * SR;
  const bar = beat * 4;
  const prog = [0, 8, 3, 10]; // minor i–VI–III–VII
  const SEMI = Array.from({ length: 25 }, (_, k) => Math.pow(2, k / 12));
  const semi = (s: number) => SEMI[s]!;
  let seed = 0x9e3779b9;
  const noise = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x7fffffff - 1; };

  const kickAmp = 0.5 + 0.4 * Math.min(1, low * 1.5);
  const hatAmp = 0.05 + 0.12 * Math.min(1, high * 3);
  const busy = level > -20; // louder input → busier arrangement

  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const barIdx = Math.floor(i / bar);
    const chord = prog[barIdx % prog.length]!;
    const inBeat = i % beat, tb = inBeat / SR;
    const beatIdx = Math.floor(i / beat) % 4;
    const eighth = beat / 2, in8 = i % eighth, t8 = in8 / SR;
    const sixteenth = beat / 4, i16 = Math.floor(i / sixteenth) % 16, t16 = (i % sixteenth) / SR;

    const kick = Math.sin(2 * Math.PI * (45 + 100 * Math.exp(-tb * 35)) * tb) * Math.exp(-tb * 7) * kickAmp;
    const snare = (beatIdx === 1 || beatIdx === 3) ? noise() * Math.exp(-tb * 18) * 0.25 : 0;
    const hat = (in8 / SR < 0.03) ? noise() * Math.exp(-t8 * 90) * hatAmp : 0;

    const fb = root * semi(chord);
    const bassEnv = Math.exp(-t8 * 6);
    const bph = 2 * Math.PI * fb * t;
    const bass = (Math.sin(bph) + 0.4 * Math.sin(2 * bph) + 0.2 * Math.sin(3 * bph)) * bassEnv * 0.28;

    const padF = fb * 4;
    const pad = (Math.sin(2 * Math.PI * padF * t) + Math.sin(2 * Math.PI * padF * semi(3) * t) + Math.sin(2 * Math.PI * padF * semi(7) * t)) * 0.045;

    const arpNotes = [0, 3, 7, 12];
    const arpF = fb * 8 * semi(arpNotes[i16 % 4]!);
    const arp = busy || barIdx >= 4 ? Math.sin(2 * Math.PI * arpF * t) * Math.exp(-t16 * 14) * 0.09 : 0;

    const fade = Math.min(1, t / 1.0, (seconds - t) / 1.5);
    const mono = (kick + snare + bass) * fade;
    L[i] = mono + (pad * 1.1 + arp * 0.7 + hat * 0.8) * fade;
    R[i] = mono + (pad * 0.9 + arp * 1.3 + hat * 1.2) * fade;
  }

  let peak = 1e-9;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]!), Math.abs(R[i]!));
  const gain = 0.89 / peak; // ≈ -1 dBFS

  const dataSize = n * 4;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
  // Bulk write via a typed view (little-endian hosts: x86/ARM). Much faster than writeInt16LE.
  const pcm = new Int16Array(buf.buffer, buf.byteOffset + 44, n * 2);
  for (let i = 0; i < n; i++) {
    pcm[2 * i] = Math.round(L[i]! * gain * 32767);
    pcm[2 * i + 1] = Math.round(R[i]! * gain * 32767);
  }
  return buf;
}
