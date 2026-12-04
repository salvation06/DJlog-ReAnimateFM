/**
 * Pure DSP helpers shared by RealFeatureExtractor (per-job analysis) and
 * LiveAnalyzer (continuous visualizer feed). All functions are allocation-light,
 * deterministic, and return finite numbers.
 */

export const SAMPLE_RATE = 48000;

/** Clamps a value to [min, max] and ensures it is finite. */
export function clampFinite(v: number, min: number, max: number, fallback = min): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** Interleaved stereo Int16 → mono float32 in [-1, 1]. */
export function stereoToMono(samples: Int16Array, out?: Float32Array): Float32Array {
  const n = samples.length >> 1;
  const mono = out && out.length === n ? out : new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mono[i] = ((samples[2 * i] ?? 0) + (samples[2 * i + 1] ?? 0)) / 65536;
  }
  return mono;
}

/** RMS level in dBFS, clamped to [-96, 0]. Silence → -96. */
export function rmsDb(x: Float32Array, start = 0, end = x.length): number {
  const n = end - start;
  if (n <= 0) return -96;
  let sum = 0;
  for (let i = start; i < end; i++) sum += x[i]! * x[i]!;
  const rms = Math.sqrt(sum / n);
  if (rms < 1.6e-5) return -96;
  return clampFinite(20 * Math.log10(rms), -96, 0, -96);
}

/** In-place iterative radix-2 FFT. `re`/`im` length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export interface BandEnergies { low: number; mid: number; high: number }

/**
 * Relative spectral energy in the three Xenyx EQ regions, each in [0,1] and
 * summing to ≤ 1: low = 20–250 Hz (80 Hz shelf), mid = 250 Hz–6 kHz (2.5 kHz
 * peak), high = 6–20 kHz (12 kHz shelf). Uses the most recent `n` samples
 * (power of two) with a Hann window.
 */
export function bandEnergies(x: Float32Array, n = 4096): BandEnergies {
  if (x.length < 256) return { low: 0, mid: 0, high: 0 };
  while (n > x.length) n >>= 1;
  const off = x.length - n;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    re[i] = x[off + i]! * w;
  }
  fft(re, im);
  const hz = SAMPLE_RATE / n;
  let low = 0, mid = 0, high = 0, total = 0;
  for (let k = 1; k < n / 2; k++) {
    const p = re[k]! * re[k]! + im[k]! * im[k]!;
    const f = k * hz;
    if (f < 20) continue;
    total += p;
    if (f < 250) low += p;
    else if (f < 6000) mid += p;
    else if (f <= 20000) high += p;
  }
  if (total < 1e-9) return { low: 0, mid: 0, high: 0 };
  return {
    low: clampFinite(low / total, 0, 1),
    mid: clampFinite(mid / total, 0, 1),
    high: clampFinite(high / total, 0, 1),
  };
}

/**
 * Tempo estimate from a 10 ms RMS envelope: positive envelope differences form
 * an onset strength curve, which is autocorrelated over 60–200 BPM lags.
 * Returns 0 when there is no rhythmic content (silence, steady tones) — never a
 * bogus maximum.
 */
export function estimateBpm(x: Float32Array): number {
  const hop = SAMPLE_RATE / 100; // 10 ms
  const frames = Math.floor(x.length / hop);
  if (frames < 150) return 0; // need ≥ 1.5 s
  const env = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) s += x[i]! * x[i]!;
    env[f] = Math.sqrt(s / hop);
  }
  const onset = new Float64Array(frames);
  let mean = 0;
  for (let f = 1; f < frames; f++) {
    const d = env[f]! - env[f - 1]!;
    onset[f] = d > 0 ? d : 0;
    mean += onset[f]!;
  }
  mean /= frames;
  let envMean = 0;
  for (let f = 0; f < frames; f++) envMean += env[f]!;
  envMean /= frames;
  // No onsets: silence, or a steady tone whose envelope only ripples (< 1% of level per hop).
  if (mean < 1e-4 || mean < 0.01 * envMean) return 0;
  for (let f = 0; f < frames; f++) onset[f] = onset[f]! - mean;

  let energy = 0;
  for (let f = 0; f < frames; f++) energy += onset[f]! * onset[f]!;
  if (energy < 1e-9) return 0;

  const lagMin = Math.round(6000 / 200); // 200 BPM → 30 hops
  const lagMax = Math.min(Math.round(6000 / 60), frames - 50); // 60 BPM → 100 hops
  const corr = (lag: number) => {
    let c = 0;
    for (let f = 0; f + lag < frames; f++) c += onset[f]! * onset[f + lag]!;
    return c / (frames - lag);
  };
  let bestLag = 0, bestCorr = 0;
  for (let lag = lagMin; lag <= lagMax; lag++) {
    const c = corr(lag);
    if (c > bestCorr) { bestCorr = c; bestLag = lag; }
  }
  // Require a clear periodic peak relative to the onset variance.
  if (bestLag === 0 || bestCorr < 0.3 * (energy / frames)) return 0;
  // Octave check: a beat at period P also correlates at 2P. Prefer the faster
  // tempo when the half-lag peak (±1 hop) is nearly as strong.
  while (Math.round(bestLag / 2) >= lagMin) {
    const h = Math.round(bestLag / 2);
    const hc = Math.max(corr(h - 1 >= lagMin ? h - 1 : h), corr(h), corr(h + 1));
    if (hc < 0.6 * bestCorr) break;
    bestLag = h;
  }
  return clampFinite(6000 / bestLag, 60, 200, 0);
}

/**
 * Dominant pitch via YIN (cumulative-mean-normalized difference, threshold
 * 0.15) over a 2048-sample window in 60–2000 Hz. Returns 0 if unvoiced/silent.
 */
export function estimatePitch(x: Float32Array, windows = 1): number {
  const W = Math.min(2048, x.length);
  if (W < 256) return 0;
  if (windows <= 1) return yinWindow(x, x.length - W, W);
  // Median of voiced estimates over evenly spaced windows: robust to drum transients.
  const n = Math.max(1, Math.min(windows, Math.floor(x.length / W)));
  const step = n > 1 ? (x.length - W) / (n - 1) : 0;
  const voiced: number[] = [];
  for (let k = 0; k < n; k++) {
    const p = yinWindow(x, Math.floor(k * step), W);
    if (p > 0) voiced.push(p);
  }
  if (voiced.length === 0 || voiced.length < n / 4) return 0;
  voiced.sort((a, b) => a - b);
  return voiced[Math.floor(voiced.length / 2)]!;
}

function yinWindow(x: Float32Array, off: number, W: number): number {
  if (rmsDb(x, off, off + W) < -60) return 0;
  const tauMin = Math.floor(SAMPLE_RATE / 2000);
  const tauMax = Math.min(Math.floor(SAMPLE_RATE / 60), W - 1);
  const half = W - tauMax;
  const d = new Float64Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let i = 0; i < half; i++) {
      const v = x[off + i]! - x[off + i + tau]!;
      s += v * v;
    }
    d[tau] = s;
  }
  let running = 0;
  let tauBest = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau]!;
    const cmnd = running > 0 ? (d[tau]! * tau) / running : 1;
    d[tau] = cmnd;
  }
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (d[tau]! < 0.2) {
      while (tau + 1 <= tauMax && d[tau + 1]! < d[tau]!) tau++;
      tauBest = tau;
      break;
    }
  }
  if (tauBest === 0) return 0;
  // Parabolic interpolation for sub-sample accuracy.
  let t = tauBest;
  if (tauBest > 1 && tauBest < tauMax) {
    const a = d[tauBest - 1]!, b = d[tauBest]!, c = d[tauBest + 1]!;
    const denom = a - 2 * b + c;
    if (Math.abs(denom) > 1e-12) t = tauBest + (0.5 * (a - c)) / denom;
  }
  return clampFinite(SAMPLE_RATE / t, 0, 20000, 0);
}

/** Downsample the most recent `span` samples to `points` peak-preserving values in [-1,1]. */
export function waveform(x: Float32Array, points = 512, span = 4800): number[] {
  const n = Math.min(span, x.length);
  const off = x.length - n;
  const out: number[] = new Array(points).fill(0);
  if (n === 0) return out;
  const step = n / points;
  for (let p = 0; p < points; p++) {
    const a = off + Math.floor(p * step);
    const b = Math.max(a + 1, off + Math.floor((p + 1) * step));
    let peak = 0;
    for (let i = a; i < b && i < x.length; i++) if (Math.abs(x[i]!) > Math.abs(peak)) peak = x[i]!;
    out[p] = Math.round(clampFinite(peak, -1, 1, 0) * 1000) / 1000;
  }
  return out;
}
