import type { PcmFrame } from '../types/audio.js';

/**
 * Overlay engine: the captured analog loop stays in the song and the AI part is
 * ADDED on top of it, beat-aligned, instead of replacing it.
 *
 *   capture ──► findLoop (whole bars, loop point refined by envelope match)
 *          ──► AI layer (generated from the loop) ──► alignLayer (phase lock)
 *          ──► arrange: intro = original alone, then original + AI layer,
 *              looped to songSeconds, fade-out, peak-safe limiter.
 */

export interface Stereo { L: Float32Array; R: Float32Array; sampleRate: number }

export interface LoopInfo {
  /** Loop length in samples (per channel). */
  length: number;
  /** Whole bars in the loop (0 when the tempo is unknown). */
  bars: number;
  bpm: number;
  seconds: number;
}

export interface MixOptions {
  songSeconds: number;
  originalGain: number;
  layerGain: number;
  /** Loops of original-only intro before the AI layer comes in. */
  introLoops: number;
}

// ---------------------------------------------------------------- conversions

export function framesToStereo(frames: PcmFrame[], sampleRate: number): Stereo {
  const total = frames.reduce((s, f) => s + (f.samples.length >> 1), 0);
  const L = new Float32Array(total), R = new Float32Array(total);
  let o = 0;
  for (const f of frames) {
    const s = f.samples;
    for (let i = 0; i + 1 < s.length; i += 2, o++) { L[o] = s[i]! / 32768; R[o] = s[i + 1]! / 32768; }
  }
  return { L, R, sampleRate };
}

export function slice(x: Stereo, start: number, length: number): Stereo {
  return { L: x.L.slice(start, start + length), R: x.R.slice(start, start + length), sampleRate: x.sampleRate };
}

export function toMono(x: Stereo): Float32Array {
  const m = new Float32Array(x.L.length);
  for (let i = 0; i < m.length; i++) m[i] = 0.5 * (x.L[i]! + x.R[i]!);
  return m;
}

/** Decode a PCM WAV (16/24/32-bit int or 32-bit float, mono or stereo). */
export function decodeWav(buf: Buffer): Stereo {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('AI layer is not a WAV file');
  }
  let off = 12, fmt = 0, ch = 0, sr = 0, bits = 0;
  let data: Buffer | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = buf.subarray(off + 8, Math.min(buf.length, off + 8 + size));
    if (id === 'fmt ') {
      fmt = body.readUInt16LE(0); ch = body.readUInt16LE(2); sr = body.readUInt32LE(4); bits = body.readUInt16LE(14);
      if (fmt === 0xfffe && body.length >= 26) fmt = body.readUInt16LE(24); // WAVE_FORMAT_EXTENSIBLE sub-format
    } else if (id === 'data') {
      data = body;
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (!data || !ch || !sr) throw new Error('WAV has no fmt/data chunk');
  const bps = bits >> 3;
  const n = Math.floor(data.length / (bps * ch));
  const L = new Float32Array(n), R = new Float32Array(n);
  const read = (p: number): number => {
    if (fmt === 3 && bits === 32) return data!.readFloatLE(p);
    if (bits === 16) return data!.readInt16LE(p) / 32768;
    if (bits === 24) return data!.readIntLE(p, 3) / 8388608;
    if (bits === 32) return data!.readInt32LE(p) / 2147483648;
    throw new Error(`Unsupported WAV format ${fmt}/${bits}-bit`);
  };
  for (let i = 0; i < n; i++) {
    const p = i * bps * ch;
    L[i] = read(p);
    R[i] = ch > 1 ? read(p + bps) : L[i]!;
  }
  return { L, R, sampleRate: sr };
}

export function encodeWav16(x: Stereo): Buffer {
  const n = x.L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(x.sampleRate, 24); buf.writeUInt32LE(x.sampleRate * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  const pcm = new Int16Array(buf.buffer, buf.byteOffset + 44, n * 2);
  for (let i = 0; i < n; i++) {
    pcm[2 * i] = Math.max(-32768, Math.min(32767, Math.round(x.L[i]! * 32767)));
    pcm[2 * i + 1] = Math.max(-32768, Math.min(32767, Math.round(x.R[i]! * 32767)));
  }
  return buf;
}

export function resample(x: Stereo, rate: number): Stereo {
  if (x.sampleRate === rate) return x;
  const ratio = x.sampleRate / rate;
  const n = Math.floor(x.L.length / ratio);
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * ratio, j = Math.floor(p), f = p - j, k = Math.min(j + 1, x.L.length - 1);
    L[i] = x.L[j]! * (1 - f) + x.L[k]! * f;
    R[i] = x.R[j]! * (1 - f) + x.R[k]! * f;
  }
  return { L, R, sampleRate: rate };
}

// ---------------------------------------------------------------- analysis

const HOP_MS = 5;

/** Onset-strength envelope (half-wave rectified RMS flux) at 5 ms hops. */
export function onsetEnvelope(mono: Float32Array, sampleRate: number): Float32Array {
  const hop = Math.round((sampleRate * HOP_MS) / 1000);
  const n = Math.floor(mono.length / hop);
  const rms = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) s += mono[j]! * mono[j]!;
    rms[i] = Math.sqrt(s / hop);
  }
  const env = new Float32Array(n);
  for (let i = 1; i < n; i++) env[i] = Math.max(0, rms[i]! - rms[i - 1]!);
  return env;
}

function corr(a: Float32Array, ai: number, b: Float32Array, bi: number, len: number): number {
  let s = 0, na = 0, nb = 0;
  for (let k = 0; k < len; k++) {
    const x = a[(ai + k) % a.length]!, y = b[(bi + k) % b.length]!;
    s += x * y; na += x * x; nb += y * y;
  }
  return na > 0 && nb > 0 ? s / Math.sqrt(na * nb) : 0;
}

/**
 * Pick a loop of whole bars (even bar count, ≤ targetSeconds + 0.5 s) and refine
 * its length ±2 % by matching the envelope at the loop point against the start,
 * so the loop repeats without a flam even when the BPM estimate is slightly off.
 */
export function findLoop(mono: Float32Array, sampleRate: number, bpm: number, targetSeconds: number): LoopInfo {
  const maxLen = mono.length;
  const fallback = Math.min(maxLen, Math.round(targetSeconds * sampleRate));
  if (!(bpm >= 50 && bpm <= 220)) {
    return { length: fallback, bars: 0, bpm: 0, seconds: fallback / sampleRate };
  }
  const barSec = 240 / bpm;
  let bars = Math.floor((targetSeconds + 0.5) / barSec);
  if (bars >= 2) bars -= bars % 2;
  bars = Math.max(1, bars);
  while (bars > 1 && bars * barSec * sampleRate > maxLen) bars--;
  const nominal = Math.round(bars * barSec * sampleRate);

  const env = onsetEnvelope(mono, sampleRate);
  const hop = Math.round((sampleRate * HOP_MS) / 1000);
  const nomHops = Math.round(nominal / hop);
  const win = Math.min(Math.round(1500 / HOP_MS), env.length - Math.ceil(nomHops * 1.02) - 1);
  let best = nominal, bestScore = -1;
  if (win > 40) {
    const span = Math.round(nomHops * 0.02);
    for (let d = -span; d <= span; d++) {
      const score = corr(env, 0, env, nomHops + d, win) - Math.abs(d) * 1e-4; // prefer nominal on ties
      if (score > bestScore) { bestScore = score; best = (nomHops + d) * hop; }
    }
  }
  const length = Math.min(best, maxLen);
  return { length, bars, bpm: (bars * 240 * sampleRate) / length, seconds: length / sampleRate };
}

/**
 * Circular shift (in samples) that best phase-locks the layer's onsets to the
 * loop's onsets. Searched within ± half a beat (or ± 250 ms without tempo).
 */
export function alignLayer(loopMono: Float32Array, layerMono: Float32Array, sampleRate: number, bpm: number): number {
  const a = onsetEnvelope(loopMono, sampleRate);
  const b = onsetEnvelope(layerMono, sampleRate);
  const len = Math.min(a.length, b.length);
  if (len < 50) return 0;
  const hop = Math.round((sampleRate * HOP_MS) / 1000);
  const halfBeatHops = bpm > 0 ? Math.round((30_000 / bpm) / HOP_MS) : Math.round(250 / HOP_MS);
  let best = 0, bestScore = -Infinity;
  for (let d = -halfBeatHops; d <= halfBeatHops; d++) {
    const score = corr(a, 0, b, (d + b.length) % b.length, len) - Math.abs(d) * 1e-5;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best * hop; // layer sample at index (i + offset) plays at loop index i
}

/** Layer fitted to exactly `length` samples, shifted by `offset`, looping if short. */
export function fitLayer(layer: Stereo, length: number, offset: number): Stereo {
  const n = layer.L.length;
  const L = new Float32Array(length), R = new Float32Array(length);
  if (n === 0) return { L, R, sampleRate: layer.sampleRate };
  for (let i = 0; i < length; i++) {
    const j = (((i + offset) % n) + n) % n;
    L[i] = layer.L[j]!; R[i] = layer.R[j]!;
  }
  return { L, R, sampleRate: layer.sampleRate };
}

function peak(x: Stereo): number {
  let p = 0;
  for (let i = 0; i < x.L.length; i++) p = Math.max(p, Math.abs(x.L[i]!), Math.abs(x.R[i]!));
  return p;
}

/** Bring the AI layer to roughly the same RMS as the original before gains apply. */
export function matchLevel(layer: Stereo, ref: Stereo): Stereo {
  const rms = (x: Stereo) => {
    let s = 0;
    for (let i = 0; i < x.L.length; i++) s += x.L[i]! * x.L[i]! + x.R[i]! * x.R[i]!;
    return Math.sqrt(s / Math.max(1, 2 * x.L.length));
  };
  const rl = rms(layer), rr = rms(ref);
  if (rl < 1e-6 || rr < 1e-6) return layer;
  const g = Math.min(8, rr / rl);
  return { L: layer.L.map((v) => v * g), R: layer.R.map((v) => v * g), sampleRate: layer.sampleRate };
}

/**
 * Song = intro (original alone) → original + AI layer, both looped to songSeconds,
 * 2 s fade-out, then normalised to -1 dBFS peak.
 */
export function arrange(original: Stereo, layer: Stereo, opts: MixOptions): Stereo {
  const sr = original.sampleRate;
  const loop = original.L.length;
  const loopsWanted = Math.max(opts.introLoops + 1, Math.round((opts.songSeconds * sr) / loop));
  const total = loopsWanted * loop;
  const L = new Float32Array(total), R = new Float32Array(total);
  const introEnd = opts.introLoops * loop;
  const fadeIn = Math.round(0.05 * sr);
  for (let i = 0; i < total; i++) {
    const k = i % loop;
    let l = original.L[k]! * opts.originalGain, r = original.R[k]! * opts.originalGain;
    if (i >= introEnd) {
      const g = opts.layerGain * Math.min(1, (i - introEnd) / fadeIn);
      l += layer.L[k]! * g; r += layer.R[k]! * g;
    }
    L[i] = l; R[i] = r;
  }
  const fade = Math.min(total, Math.round(2 * sr));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    L[total - 1 - i]! *= g; R[total - 1 - i]! *= g;
  }
  const out: Stereo = { L, R, sampleRate: sr };
  const p = peak(out);
  if (p > 1e-4) { // normalise to -1 dBFS peak (quiet mixer inputs get lifted, max +26 dB)
    const g = Math.min(20, 0.891 / p);
    for (let i = 0; i < total; i++) { L[i]! *= g; R[i]! *= g; }
  }
  return out;
}
