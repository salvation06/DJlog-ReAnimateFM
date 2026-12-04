# ReAnimate FM — Tasks

All tasks produce interface stubs, mock implementations, and type contracts only.
Method bodies in real implementations use `todo!()` (Rust) or `throw new Error('NotImplemented')` (TypeScript) until the task is explicitly marked for implementation.

---

## Phase 1 — Rust CLAP Plugin (Hardware Ingestion)

- [ ] **T1.1** Define `AudioSource` trait with `read_frame`, `control_events`, `activate`, `deactivate`
- [ ] **T1.2** Implement `SpscRingBuffer` (producer/consumer pair, lock-free, no alloc)
- [ ] **T1.3** Implement `MockAudioSource` (440 Hz sine tone, deterministic)
- [ ] **T1.4** Implement `PipeWriter` with 8-byte framing protocol (magic + type + uint24 length)
- [ ] **T1.5** Stub `XenyxAudioSource` — ASIO callback pushes to ring buffer, pipe writer thread drains it
- [ ] **T1.6** Stub `ControlEvent` serialization (serde_json → pipe)
- [ ] **T1.7** Write unit tests for `PipeWriter` framing round-trip

## Phase 2 — MCP Server Types & Interfaces (Node.js)

- [ ] **T2.1** Define `PcmFrame`, `ControlEvent`, `MixerState`, `AnalogSignalFrame` types
- [ ] **T2.2** Define `SongGenerationPromptSchema` (Zod) and `SongGenerationPrompt` type
- [ ] **T2.3** Define `AudioTrackArtifact` and `JobStatus` types
- [ ] **T2.4** Define `PipeReader` interface + `isPcmFrame` / `isControlEvent` guards
- [ ] **T2.5** Define `FeatureExtractor` interface
- [ ] **T2.6** Define `SongGenerationAdapter` interface
- [ ] **T2.7** Define `Mp3Encoder` interface

## Phase 3 — Mock Providers (simulate mode)

- [ ] **T3.1** Implement `MockPipeReader` (sine tone frames, no hardware)
- [ ] **T3.2** Implement `MockFeatureExtractor` (hardcoded deterministic frame)
- [ ] **T3.3** Implement `MockSongGenerationAdapter` (resolves <100ms, returns silence WAV)
- [ ] **T3.4** Verify simulate mode: `npm run simulate` produces a valid MP3 end-to-end

## Phase 4 — Feature Extraction & Prompt Building

- [ ] **T4.1** Implement `FrameBuffer` (sliding 4s window, isFull, flatten)
- [ ] **T4.2** Implement `RealFeatureExtractor` (RMS dBFS, BPM autocorrelation, 3-band energy, pitch)
- [ ] **T4.3** Write PBT-1: Analog Bounds Invariant (`fast-check`, 100 runs)
- [ ] **T4.4** Implement `PromptBuilder` (style hints, text prompt assembly, WAV embedding)
- [ ] **T4.5** Write PBT-2: Prompt Determinism Invariant (`fast-check`, 200 runs)

## Phase 5 — AI Adapter & Output

- [ ] **T5.1** Implement `AceStepAdapter` with child process manager (spawn → health-check → restart)
- [ ] **T5.2** Implement `FfmpegMp3Encoder` (fluent-ffmpeg, 320kbps stereo)
- [ ] **T5.3** Implement `ArtifactStore` (in-memory + filesystem)
- [ ] **T5.4** Implement `JobRunner` (orchestrates Tier 2 → Tier 3, 10-min timeout)
- [ ] **T5.5** Implement `PipelineManager` (read loop, control event dispatch, trigger runner)

## Phase 6 — MCP Server Surface

- [ ] **T6.1** Register `reanimatefm_start` tool
- [ ] **T6.2** Register `reanimatefm_stop` tool
- [ ] **T6.3** Register `reanimatefm_status` tool
- [ ] **T6.4** Register `reanimatefm_list` tool
- [ ] **T6.5** Register `reanimatefm_download` tool
- [ ] **T6.6** Add `/visualizer/latest` and `/visualizer/artifacts` HTTP endpoints for the Rust visualizer

## Phase 7 — Rust Visualizer (egui + wgpu)

- [ ] **T7.1** Define `VisualizerFrame` and `ArtifactSummary` types
- [ ] **T7.2** Implement `VisualizerPoller` (100ms HTTP poll of MCP server)
- [ ] **T7.3** Implement VU meter widget (RMS dBFS, color-coded green/yellow/red)
- [ ] **T7.4** Implement waveform strip (last 512 samples, egui_plot Line)
- [ ] **T7.5** Implement 3-band EQ bar chart (Low/Mid/High, egui_plot BarChart)
- [ ] **T7.6** Implement RMS history strip (5-second rolling, Line plot)
- [ ] **T7.7** Implement job status panel (queued/generating/ready/failed with color)
- [ ] **T7.8** Implement artifact scroll list (bottom panel)

## Phase 8 — Integration & Submission

- [ ] **T8.1** End-to-end simulate mode test: `npm run simulate` → MP3 in `output/artifacts/`
- [ ] **T8.2** Visualizer connects to MCP server and displays live data
- [ ] **T8.3** Verify `.kiro/` is committed and not in `.gitignore`
- [ ] **T8.4** Write `DEVPOST_NOTES.md` submission summary
- [ ] **T8.5** Tag v1.0.0 release on GitHub
