import { estimateBpm, estimatePitch, bandEnergies, rmsDb, SAMPLE_RATE } from '../src/features/dsp.js';
import { MockPipeReader } from '../src/features/MockPipeReader.js';
import { RealFeatureExtractor } from '../src/features/RealFeatureExtractor.js';
import { DEFAULT_MIXER_STATE, type PcmFrame } from '../src/types/audio.js';

const sine = (hz: number, seconds: number, amp = 0.5) =>
  Float32Array.from({ length: seconds * SAMPLE_RATE }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE));

describe('dsp', () => {
  it('silence → bpm 0, pitch 0, -96 dBFS (regression: silence used to read as 200 BPM)', () => {
    const x = new Float32Array(4 * SAMPLE_RATE);
    expect(estimateBpm(x)).toBe(0);
    expect(estimatePitch(x)).toBe(0);
    expect(rmsDb(x)).toBe(-96);
  });

  it('steady tone has no tempo', () => {
    expect(estimateBpm(sine(440, 4))).toBe(0);
  });

  it('detects pitch of a 440 Hz sine within 1%', () => {
    expect(Math.abs(estimatePitch(sine(440, 1)) - 440)).toBeLessThan(4.4);
  });

  it('detects pitch of a 110 Hz sine within 1%', () => {
    expect(Math.abs(estimatePitch(sine(110, 1)) - 110)).toBeLessThan(1.1);
  });

  it('puts an 80 Hz tone in the low band and a 12 kHz tone in the high band', () => {
    expect(bandEnergies(sine(80, 1)).low).toBeGreaterThan(0.9);
    expect(bandEnergies(sine(12000, 1)).high).toBeGreaterThan(0.9);
    expect(bandEnergies(sine(2500, 1)).mid).toBeGreaterThan(0.9);
  });

  it('a full-scale sine reads about -3 dBFS', () => {
    expect(rmsDb(sine(440, 1, 1))).toBeCloseTo(-3.01, 1);
  });

  it('estimates 120 BPM from the simulate-mode drum signal', async () => {
    const reader = new MockPipeReader(120);
    await reader.connect();
    // Bypass wall-clock pacing: generate 4 s of frames directly.
    const frames: PcmFrame[] = [];
    for (let i = 0; i < 375; i++) frames.push((reader as unknown as { generateFrame(): PcmFrame }).generateFrame());
    await reader.disconnect();
    const f = new RealFeatureExtractor().extract(frames, DEFAULT_MIXER_STATE);
    expect(Math.abs(f.bpmEstimate - 120)).toBeLessThanOrEqual(3);
    expect(Math.abs(f.dominantPitchHz - 440)).toBeLessThan(10);
    expect(f.rmsDb).toBeGreaterThan(-30);
  });
});

describe('dsp — kick + tone (reanimate-feed --mock style signal)', () => {
  // 220 Hz sine + a decaying 60 Hz kick every 0.5 s (120 BPM).
  const x = Float32Array.from({ length: 4 * SAMPLE_RATE }, (_, i) => {
    const t = i / SAMPLE_RATE;
    const tb = (i % (SAMPLE_RATE / 2)) / SAMPLE_RATE;
    return 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.6 * Math.sin(2 * Math.PI * 60 * tb) * Math.exp(-tb * 12);
  });
  it('reads 120 BPM, not the 60 BPM half-tempo', () => {
    expect(Math.abs(estimateBpm(x) - 120)).toBeLessThanOrEqual(3);
  });
  it('finds the 220 Hz tone under the kick', () => {
    expect(Math.abs(estimatePitch(x, 16) - 220)).toBeLessThan(5);
  });
});
