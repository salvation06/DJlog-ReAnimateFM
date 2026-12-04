# ReAnimate FM — Requirements

## Overview

ReAnimate FM is an MCP streaming server that accepts live analog audio from a Behringer Xenyx Q802USB mixer (via transit DAW CLAP plugin), extracts musical features, generates an AI song via ACE-Step 1.5 running locally, and produces an MP3 file. It exposes its entire pipeline as MCP tools consumable by Kiro IDE or any MCP client. A real-time Rust visualizer (egui + wgpu) renders the live signal and job status.

---

## Functional Requirements

### FR-1 — Hardware Detection
**WHEN** the MCP server starts AND the named pipe `\\.\pipe\reanimatefm` is available  
**THEN** the server must connect within 5 seconds and emit a `hardware_connected` log event.

**WHEN** the pipe is unavailable OR `REANIMATEFM_MODE=simulate` is set  
**THEN** the server must fall back to `MockPipeReader` without crashing AND emit `simulation_mode_active`.

### FR-2 — PCM Frame Ingestion
**WHEN** connected to the named pipe  
**THEN** the server must read the 8-byte framing header (magic `0x52454E4D`, type, uint24 length), decode the payload, and buffer 16-bit stereo 48kHz PCM in a 4-second sliding window.

**WHEN** a frame contains all-zero samples (silence)  
**THEN** it must still be buffered — silence is valid input.

**WHEN** a frame header has unexpected magic bytes  
**THEN** the reader must resync by scanning forward for the magic sequence without crashing.

### FR-3 — Control Event Ingestion
**WHEN** the CLAP plugin emits a `ControlEvent` JSON payload (type byte `0x01`)  
**THEN** the server must parse it and update the in-memory `MixerState` for the next `AnalogSignalFrame`.

### FR-4 — Feature Extraction
**WHEN** the 4-second buffer reaches capacity OR `reanimatefm_start` is called  
**THEN** `RealFeatureExtractor` must produce an `AnalogSignalFrame` with:
- `rmsDb` ∈ [-96.0, 0.0] (dBFS)
- `bpmEstimate` ∈ [60, 200] or 0 if undetectable
- `dominantPitchHz` ≥ 0
- `bandEnergyLow`, `bandEnergyMid`, `bandEnergyHigh` ∈ [0.0, 1.0]
- All fields finite — no NaN, no Infinity *(PBT-1 target)*

### FR-5 — Prompt Construction
**WHEN** a valid `AnalogSignalFrame` is produced  
**THEN** `PromptBuilder.build()` must produce a `SongGenerationPrompt` where:
- `textPrompt.length > 0`
- `audioClipBase64.length > 0`
- `styleHints.length >= 1`
- Passes `SongGenerationPromptSchema` Zod validation *(PBT-2 target)*

### FR-6 — AI Song Generation Lifecycle
**WHEN** a `SongGenerationPrompt` is ready  
**THEN** `AceStepAdapter.generate()` must POST to `localhost:8001/generate`  
AND create an `AudioTrackArtifact` transitioning: `queued` → `generating` → `ready` or `failed`  
AND poll every 5 seconds, timeout at 10 minutes.

**WHEN** `REANIMATEFM_MODE=simulate`  
**THEN** `MockSongGenerationAdapter` must resolve in <100ms with no network call.

### FR-7 — MP3 Output
**WHEN** an artifact reaches `ready`  
**THEN** `FfmpegMp3Encoder` must encode the audio to 320kbps stereo MP3 at `output/artifacts/{jobId}.mp3`.

### FR-8 — MCP Tool Surface
Five tools exposed: `reanimatefm_start`, `reanimatefm_stop`, `reanimatefm_status`, `reanimatefm_list`, `reanimatefm_download`.

### FR-9 — Visualizer Data Endpoints
**WHEN** the Rust visualizer polls `GET /visualizer/latest`  
**THEN** the server must return a `VisualizerFrame` JSON object with current signal data and job status.

**WHEN** the visualizer polls `GET /visualizer/artifacts`  
**THEN** the server must return an array of `ArtifactSummary` objects.

### FR-10 — Simulate Mode (End-to-End)
**WHEN** `REANIMATEFM_MODE=simulate`  
**THEN** the full pipeline must run with mock providers, produce a real MP3 in `output/artifacts/`, and all MCP tools must respond correctly — no hardware, no GPU, no API key required.

---

## Non-Functional Requirements

| ID | Requirement |
|---|---|
| NFR-1 | `start` to `queued` artifact: < 500ms |
| NFR-2 | Simulate mode start to MP3 written: < 2 seconds |
| NFR-3 | Server must not crash on malformed pipe frames — log warning and skip |
| NFR-4 | `STABILITY_API_KEY` / secrets never appear in logs or MCP responses |
| NFR-5 | Named pipe framing must resync after partial write or reconnect |
| NFR-6 | Visualizer renders at ≥ 20 FPS on integrated GPU |

---

## Acceptance Criteria

| ID | Criterion |
|---|---|
| AC-1 | Server starts and falls back to simulate mode when pipe is absent |
| AC-2 | PBT-1: `RealFeatureExtractor` produces all-finite values for silence, clipping, DC offset (100 runs) |
| AC-3 | PBT-2: `PromptBuilder` produces valid non-empty prompt for any `AnalogSignalFrame` (200 runs) |
| AC-4 | Simulate mode produces a `.mp3` file in `output/artifacts/` |
| AC-5 | All 5 MCP tools respond correctly in simulate mode |
| AC-6 | Visualizer connects and renders VU meter + waveform + job status |
| AC-7 | Server survives 1000 malformed pipe frames without crashing |
| AC-8 | `.kiro/` directory is committed and NOT in `.gitignore` |
