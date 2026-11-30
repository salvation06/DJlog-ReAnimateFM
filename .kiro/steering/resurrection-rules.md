# ReAnimate FM — Resurrection Rules (Scaffolding Phase)

## Purpose

These rules govern Kiro's behavior during the scaffolding and stub-generation phase of the project. The goal is a fully compiling, end-to-end runnable skeleton on Day 1, even when physical hardware is disconnected and no Stability AI API key is present.

## Rule 1 — All Hardware I/O Must Be Behind a Mockable Interface

Every point where the system touches the named pipe (`\\.\pipe\reanimatefm`) or the Windows ASIO/WASAPI subsystem must be accessed through an interface, not a concrete implementation.

**TypeScript:**
```typescript
// CORRECT — always code to this interface
interface PipeReader {
  connect(): Promise<void>;
  readFrame(): Promise<PcmFrame | ControlEvent | null>;
  disconnect(): Promise<void>;
  readonly isConnected: boolean;
}

// MockPipeReader returns deterministic synthetic frames
// RealPipeReader connects to \\.\pipe\reanimatefm
```

**Rust (CLAP plugin):**
```rust
pub trait AudioSource: Send {
    fn read_frame(&mut self) -> Option<PcmFrame>;
    fn control_events(&mut self) -> Vec<ControlEvent>;
}
// MockAudioSource: returns sine wave at 440Hz
// XenyxAudioSource: reads from ASIO callback buffer
```

Kiro must generate both the real and mock implementation stubs for every interface. Method bodies in the real implementation use `throw new Error('NotImplemented')` or Rust `todo!()`. Mock implementations return deterministic, hardcoded values.

## Rule 2 — All Third-Party AI API Calls Must Be Behind the Adapter Interface

No code outside `mcp-server/src/adapters/` may import an HTTP client or reference the Stability AI base URL directly.

```typescript
interface SongGenerationAdapter {
  generate(prompt: SongGenerationPrompt): Promise<string>; // returns jobId
  pollStatus(jobId: string): Promise<JobStatus>;
  downloadResult(jobId: string): Promise<Buffer>; // raw audio bytes
}

// MockSongGenerationAdapter: returns a pre-recorded 5-second sine tone as WAV
// StabilityAudioAdapter: calls platform.stability.ai REST API
```

The mock adapter must resolve synchronously within 100ms so the full pipeline can be exercised in CI without network access.

## Rule 3 — Simulation Mode

When the environment variable `REANIMATEFM_MODE=simulate` is set, the server must:
1. Use `MockPipeReader` instead of `RealPipeReader`
2. Use `MockSongGenerationAdapter` instead of `StabilityAudioAdapter`
3. Produce a valid MP3 file from the mock audio buffer
4. Emit correct MCP tool results with status `ready`

This mode must work with zero external dependencies — no hardware, no API key, no internet.

## Rule 4 — No Method Body Until the Interface is Defined

Kiro must not generate implementation logic before the interface and its TypeScript type contract exist. Sequence: interface → mock stub → real stub → implementation.

## Rule 5 — PBT Invariants Are Non-Negotiable

Kiro must flag these two invariants for property-based testing using `fast-check` in every implementation it generates for Tier 2:

**Invariant A — Analog Bounds:**
For any arbitrary `PcmFrame` (including silence, clipping at ±32767, DC offset at max), `FeatureExtractor.extract()` must produce an `AnalogSignalFrame` where:
- `bandEnergyLow`, `bandEnergyMid`, `bandEnergyHigh` ∈ [0.0, 1.0]
- `rmsDb` ∈ [-96.0, 0.0]
- No field is `NaN` or `Infinity`

**Invariant B — Prompt Determinism:**
For any valid `AnalogSignalFrame`, `PromptBuilder.build()` must produce a `SongGenerationPrompt` where:
- `textPrompt.length > 0`
- `audioClipBase64.length > 0`
- `styleHints.length >= 1`
- The result passes `SongGenerationPromptSchema` (Zod schema validation)

## Rule 6 — `.kiro/` Is Never Gitignored

The `.kiro/` directory must never appear in `.gitignore`. This is a Kiroween submission requirement.

## Rule 7 — DEVPOST_NOTES.md Is Always Current

After every spec task completion, the `on-spec-task-complete` hook updates `DEVPOST_NOTES.md` with a one-line entry describing which Kiro feature was exercised. This file is the submission write-up source of truth.
