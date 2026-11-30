import * as fc from 'fast-check';
import { PromptBuilder } from '../src/features/PromptBuilder.js';
import { SongGenerationPromptSchema } from '../src/types/prompt.js';
import type { AnalogSignalFrame, MixerState } from '../src/types/audio.js';

const builder = new PromptBuilder();

const arbitraryMixerState = fc.record({
  gainChannel1: fc.float({ min: 0, max: 1, noNaN: true }),
  gainChannel2: fc.float({ min: 0, max: 1, noNaN: true }),
  eqLow: fc.float({ min: 0, max: 1, noNaN: true }),
  eqMid: fc.float({ min: 0, max: 1, noNaN: true }),
  eqHigh: fc.float({ min: 0, max: 1, noNaN: true }),
  compressorActive: fc.boolean(),
  phantomPower: fc.boolean(),
}) as fc.Arbitrary<MixerState>;

const arbitrarySignalFrame = fc.record({
  timestampMs: fc.nat(),
  sequenceId: fc.nat(),
  rmsDb: fc.float({ min: -96.0, max: 0.0, noNaN: true }),
  bpmEstimate: fc.oneof(fc.constant(0), fc.integer({ min: 60, max: 200 })),
  dominantPitchHz: fc.float({ min: 0, max: 20000, noNaN: true }),
  bandEnergyLow: fc.float({ min: 0.0, max: 1.0, noNaN: true }),
  bandEnergyMid: fc.float({ min: 0.0, max: 1.0, noNaN: true }),
  bandEnergyHigh: fc.float({ min: 0.0, max: 1.0, noNaN: true }),
  mixerState: arbitraryMixerState,
}) as fc.Arbitrary<AnalogSignalFrame>;

describe('PBT-2 — Prompt Determinism Invariant', () => {
  it('always produces a valid SongGenerationPrompt for any AnalogSignalFrame', () => {
    fc.assert(
      fc.property(arbitrarySignalFrame, (frame) => {
        const prompt = builder.build(frame, Buffer.alloc(0));
        const result = SongGenerationPromptSchema.safeParse(prompt);
        return result.success;
      }),
      { numRuns: 200 },
    );
  });

  it('always produces a non-empty textPrompt', () => {
    fc.assert(
      fc.property(arbitrarySignalFrame, (frame) => {
        const prompt = builder.build(frame, Buffer.alloc(0));
        return prompt.textPrompt.length > 0;
      }),
      { numRuns: 200 },
    );
  });
});
