---
name: on-save-typecheck
event: file_save
pattern: "mcp-server/src/**/*.ts"
---

# On Save — TypeScript Type Check

When any `.ts` file in `mcp-server/src/` is saved:

1. Run `cd mcp-server && npx tsc --noEmit` and report any type errors inline.
2. Verify that every new interface file has a corresponding Mock implementation file.
   - `RealPipeReader.ts` → `MockPipeReader.ts` ✓
   - `RealFeatureExtractor.ts` → `MockFeatureExtractor.ts` ✓
   - `AceStepAdapter.ts` → `MockSongGenerationAdapter.ts` ✓
   - `FfmpegMp3Encoder.ts` → no mock required (pure ffmpeg wrapper)
3. If a new interface is added without a mock, flag it as a warning.
4. Check that no file imports directly from `adapters/` outside of `ServiceFactory.ts` and `server.ts`.
