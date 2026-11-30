import * as fc from 'fast-check';
import { RealFeatureExtractor } from '../src/features/RealFeatureExtractor.js';
import { DEFAULT_MIXER_STATE } from '../src/types/audio.js';
import type { PcmFrame } from '../src/types/audio.js';

const extractor = new RealFeatureExtractor();

const arbitraryPcmFrame = fc.record({
  samples: fc.int16Array({ minLength: 1024, maxLength: 1024 }),
  timestampMs: fc.nat(),
  sequenceId: fc.nat(),
}) as fc.Arbitrary<PcmFrame>;

const arbitraryPcmBuffer = fc.array(arbitraryPcmFrame, { minLength: 1, maxLength: 48 });

describe('PBT-1 — Analog Bounds Invariant', () => {
  it('always produces finite values in range for any PCM input', () => {
    fc.assert(
      fc.property(arbitraryPcmBuffer, (frames) => {
        const result = extractor.extract(frames, DEFAULT_MIXER_STATE);
        return (
          Number.isFinite(result.rmsDb) &&
          result.rmsDb >= -96.0 && result.rmsDb <= 0.0 &&
          Number.isFinite(result.bandEnergyLow) &&
          result.bandEnergyLow >= 0.0 && result.bandEnergyLow <= 1.0 &&
          Number.isFinite(result.bandEnergyMid) &&
          result.bandEnergyMid >= 0.0 && result.bandEnergyMid <= 1.0 &&
          Number.isFinite(result.bandEnergyHigh) &&
          result.bandEnergyHigh >= 0.0 && result.bandEnergyHigh <= 1.0 &&
          Number.isFinite(result.bpmEstimate) &&
          result.bpmEstimate >= 0 && result.bpmEstimate <= 200 &&
          Number.isFinite(result.dominantPitchHz)
        );
      }),
      { numRuns: 100 },
    );
  });
});
