import { findLoop, alignLayer, fitLayer, arrange, onsetEnvelope, type Stereo } from '../src/output/LayerMixer.js';

const SR = 48000;

/** Kicks every beat at `bpm`, starting `phase` samples in. */
function kicks(seconds: number, bpm: number, phase = 0): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR));
  const beat = (60 / bpm) * SR;
  for (let b = phase; b < x.length; b += beat) {
    const s = Math.round(b);
    for (let i = 0; i < 2400 && s + i < x.length; i++) x[s + i] = 0.8 * Math.sin((2 * Math.PI * 60 * i) / SR) * Math.exp(-i / 600);
  }
  return x;
}
const st = (m: Float32Array): Stereo => ({ L: m, R: m.slice(), sampleRate: SR });

describe('LayerMixer overlay', () => {
  it('cuts the capture to whole bars near the requested length', () => {
    const loop = findLoop(kicks(18, 120), SR, 120, 16);
    expect(loop.bars).toBe(8);
    expect(loop.seconds).toBeCloseTo(16, 1);
  });

  it('corrects a slightly wrong BPM estimate at the loop point', () => {
    // Real tempo 121 BPM, estimate says 120: 8 bars should be 15.87 s, not 16 s.
    const loop = findLoop(kicks(18, 121), SR, 120, 16);
    expect(loop.seconds).toBeCloseTo((8 * 240) / 121, 1);
  });

  it('phase-locks a late layer onto the loop', () => {
    const loop = kicks(4, 120);
    const late = kicks(4, 120, 0.1 * SR); // layer's kicks 100 ms late
    const off = alignLayer(loop, late, SR, 120);
    expect(Math.abs(off - 0.1 * SR)).toBeLessThan(0.01 * SR);
    const fitted = fitLayer(st(late), loop.length, off);
    const a = onsetEnvelope(loop, SR), b = onsetEnvelope(fitted.L, SR);
    expect(a.indexOf(Math.max(...a))).toBeCloseTo(b.indexOf(Math.max(...b)), -1);
  });

  it('keeps the original in the song and adds the layer after the intro', () => {
    const orig = st(new Float32Array(SR).fill(0.25));
    const layer = st(new Float32Array(SR).fill(0.5));
    const song = arrange(orig, layer, { songSeconds: 4, originalGain: 1, layerGain: 1, introLoops: 1 });
    expect(song.L.length).toBe(4 * SR);
    const intro = song.L[SR / 2]!, body = song.L[SR + SR / 2]!;
    // After normalisation the ratio survives: body = original + layer = 3x the original-only intro.
    expect(body / intro).toBeCloseTo(3, 2);
  });
});

import { FrameBuffer } from '../src/features/FrameBuffer.js';

describe('FrameBuffer capture', () => {
  it('fills when capacity is not a whole number of 1024-sample frames (18 s capture)', () => {
    const buf = new FrameBuffer(18, 48000); // 1,728,000 samples = 1687.5 frames
    const frame = { timestamp: 0, sequenceId: 0, sampleRate: 48000, samples: new Int16Array(1024) };
    let n = 0;
    while (!buf.isFull() && n < 5000) { buf.append({ ...frame, sequenceId: n++ } as never); }
    expect(buf.isFull()).toBe(true);
    expect(n).toBe(1688);
    expect(buf.sampleCount).toBeGreaterThanOrEqual(buf.capacity);
  });
});
