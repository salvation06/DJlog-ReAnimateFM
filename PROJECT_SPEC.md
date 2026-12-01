# DJlog — ReAnimate FM
## Project Specification & Technical Reference

> **Kiroween 2026 — Resurrection Category**  
> Built with Kiro IDE · DivaSwarm v7.4.0 · ACE-Step 1.5 · transit DAW · egui + wgpu  
> License: Apache 2.0

---

## Table of Contents

1. [What This Project Does](#1-what-this-project-does)
2. [System Overview](#2-system-overview)
3. [End-to-End Signal Flow](#3-end-to-end-signal-flow)
4. [Three-Tier Architecture](#4-three-tier-architecture)
5. [Component Reference](#5-component-reference)
6. [Code Location Map](#6-code-location-map)
7. [Data Contracts](#7-data-contracts)
8. [Wire Protocol](#8-wire-protocol)
9. [MCP Tool Surface](#9-mcp-tool-surface)
10. [Visualizer Dashboard](#10-visualizer-dashboard)
11. [Run Modes](#11-run-modes)
12. [Environment Variables](#12-environment-variables)
13. [Build Status](#13-build-status)
14. [Kiro Feature Usage](#14-kiro-feature-usage)
15. [Task Completion Status](#15-task-completion-status)

---

## 1. What This Project Does

ReAnimate FM is a **custom MCP (Model Context Protocol) streaming server** that bridges a physical analog mixer to a local AI music generation engine and renders the result as an MP3 file.

You plug a **Behringer Xenyx Q802USB** mixer into a Windows machine. The system captures your live analog signal — vocals, instruments, whatever you route through the mixer — analyzes it for musical features (tempo, key, EQ balance, loudness), and feeds that analysis plus a 4-second audio clip to **ACE-Step 1.5**, an open-source local AI music generator. The AI produces a full track inspired by your input, which is encoded to MP3 and made available through Kiro IDE or any MCP-compatible client.

A real-time **Rust visualizer** (built with egui + wgpu) renders the live signal as it flows: VU meter, waveform strip, 3-band EQ bars, BPM counter, job status panel, and a scrollable list of completed MP3 artifacts.

**What makes this a Kiroween "Resurrection" submission:** it resurrects analog hardware — a physical mixer with knobs, EQ, phantom power, and a compressor — and routes its signal into modern AI music generation through a custom MCP interface that Kiro IDE can directly control.

---

## 2. System Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                    HARDWARE (physical)                               │
│                                                                     │
│   Behringer Xenyx Q802USB                                           │
│   • 2-channel XLR/TRS input                                         │
│   • 16-bit / 48kHz / USB Audio Class 2                              │
│   • 3-band EQ: 80Hz Low · 2.5kHz Mid · 12kHz High                 │
│   • Phantom power · Compressor · Gain knobs                         │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ USB (ASIO / WASAPI)
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    TIER 1 — Hardware Ingestion (Rust)                │
│                                                                     │
│   transit DAW  (open-source, Apache 2.0)                           │
│   └── reanimate-capture  CLAP plugin                                │
│       • ASIO callback → lock-free SPSC ring buffer                  │
│       • Pipe writer thread drains ring buffer                       │
│       • Writes PCM frames + JSON control events                     │
│       • Named pipe: \\.\pipe\reanimatefm                           │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ Windows Named Pipe
                           │ 8-byte framing protocol
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    TIER 2 — Signal Processing (Node.js / TS)         │
│                                                                     │
│   RealPipeReader  →  FrameBuffer (4s sliding window)               │
│   RealFeatureExtractor:                                             │
│   • RMS level (dBFS)        • BPM via onset autocorrelation        │
│   • Dominant pitch (Hz)     • 3-band energy (normalized 0–1)       │
│   • Mixer knob / EQ state snapshot                                  │
│   PromptBuilder:                                                    │
│   • Derives style hints from signal analysis                        │
│   • Assembles English text prompt                                   │
│   • Embeds 4-second WAV clip as base64                             │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ SongGenerationPrompt (JSON)
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    TIER 3 — AI Generation (Node.js / Python)         │
│                                                                     │
│   AceStepAdapter → ACE-Step 1.5 REST API (localhost:8001)          │
│   • POST /generate  { prompt, audio_reference, duration, tags }    │
│   • Poll GET /status/{job_id} every 5 seconds                      │
│   • Download audio on completion                                    │
│   FfmpegMp3Encoder → 320kbps stereo MP3                            │
│   ArtifactStore  → output/artifacts/{jobId}.mp3                    │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ MCP stdio / SSE  (port 3721)
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    OUTPUT LAYER                                      │
│                                                                     │
│   Kiro IDE  — reanimatefm/* MCP tools                              │
│   Rust Visualizer  — egui + wgpu dashboard (port 3722)             │
│   output/artifacts/{jobId}.mp3  — final MP3 file                   │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 3. End-to-End Signal Flow

This is the step-by-step journey from analog signal to MP3 file.

```
Step 1  ──────────────────────────────────────────────────────────────
  You play audio through the Behringer Xenyx Q802USB.
  Microphone, instrument, or playback — anything into the mixer.

Step 2  ──────────────────────────────────────────────────────────────
  transit DAW (Rust) receives 16-bit / 48kHz stereo PCM via ASIO.
  The reanimate-capture CLAP plugin's process() callback fires
  for every audio buffer (512 frames ≈ 10.7ms at 48kHz).

Step 3  ──────────────────────────────────────────────────────────────
  [ASIO callback — zero alloc, no syscalls]
  Plugin pushes each PcmFrame into a lock-free SPSC ring buffer.
  Knob / EQ changes become ControlEvent structs in a side channel.

Step 4  ──────────────────────────────────────────────────────────────
  [Pipe writer thread — separate from ASIO]
  Thread drains the ring buffer and writes each frame to the
  Windows named pipe using the 8-byte framing protocol:
    magic(4) | type(1) | length(3) | payload(N)

Step 5  ──────────────────────────────────────────────────────────────
  RealPipeReader (Node.js) reads from \\.\pipe\reanimatefm.
  It parses the 8-byte header, validates magic bytes, and
  re-syncs if a partial write occurred (rescan for magic).

Step 6  ──────────────────────────────────────────────────────────────
  PipeMessage is dispatched:
  • PcmFrame  →  FrameBuffer.append()
  • ControlEvent  →  PipelineManager.applyControlEvent()
                     (updates live MixerState)

Step 7  ──────────────────────────────────────────────────────────────
  FrameBuffer accumulates frames in a sliding 4-second window
  (192,000 stereo samples at 48kHz). When isFull() returns true,
  the pipeline triggers generation.

Step 8  ──────────────────────────────────────────────────────────────
  RealFeatureExtractor.extract(frames, mixerState):
  • Converts stereo PCM → mono float32
  • Computes RMS dBFS
  • Estimates BPM via half-wave rectified onset autocorrelation
  • Estimates dominant pitch via YIN-lite autocorrelation
  • Computes 3-band DFT energy (80Hz, 2.5kHz, 12kHz)
  • Clamps all values to defined ranges — no NaN, no Infinity
  Returns: AnalogSignalFrame

Step 9  ──────────────────────────────────────────────────────────────
  PromptBuilder.build(frame, wavBuffer):
  • Maps signal features → style hint strings
    e.g. bandEnergyLow > 0.6  →  "heavy bass"
         bpmEstimate >= 140   →  "uptempo, driving rhythm"
         rmsDb > -12          →  "energetic, loud"
  • Assembles English text prompt from hints + numeric values
  • Encodes the 4-second WAV clip as base64 (audio reference)
  Returns: SongGenerationPrompt (Zod-validated)

Step 10 ──────────────────────────────────────────────────────────────
  AceStepAdapter.connect() ensures ACE-Step process is running.
  If not, spawns: uv run acestep-api  (localhost:8001)
  Health-checks with GET /health (3 retries, 2s timeout each).

Step 11 ──────────────────────────────────────────────────────────────
  AceStepAdapter.generate(prompt):
  POST http://localhost:8001/generate
  Body: { prompt, audio_reference, duration: 30, tags }
  Returns: { job_id }
  ArtifactStore creates AudioTrackArtifact  status: "queued"

Step 12 ──────────────────────────────────────────────────────────────
  JobRunner polls GET /status/{job_id} every 5 seconds.
  status transitions: queued → generating → ready (or failed)
  Timeout: 10 minutes.

Step 13 ──────────────────────────────────────────────────────────────
  On "ready": AceStepAdapter.downloadResult(job_id)
  Downloads raw audio bytes from the ACE-Step server.

Step 14 ──────────────────────────────────────────────────────────────
  FfmpegMp3Encoder.encode(wavBuffer, outputPath):
  • Writes WAV to temp file
  • Runs ffmpeg: -acodec libmp3lame -ab 320k -ac 2 -ar 48000
  • Writes output/artifacts/{jobId}.mp3
  • Cleans up temp file

Step 15 ──────────────────────────────────────────────────────────────
  ArtifactStore.update(jobId, { status: "ready", mp3Path, ... })
  MCP server: reanimatefm/status now returns the complete artifact.
  reanimatefm/download returns the MP3 as base64.

Step 16 ──────────────────────────────────────────────────────────────
  Rust Visualizer polls GET /visualizer/latest every 100ms.
  Dashboard updates: VU meter, waveform, EQ bars, job status,
  artifact list — all rendered live via egui + wgpu.
```

---

## 4. Three-Tier Architecture

The architecture enforces strict boundary separation. No tier may import from a non-adjacent tier. All cross-tier communication happens through the defined interfaces.

```
┌──────────────────────────────────────────────────────┐
│  TIER 1 — Hardware Ingestion                          │
│  Language: Rust                                       │
│  Location: clap-plugin/                              │
│                                                      │
│  Responsibility:                                     │
│  Capture raw PCM + control events from ASIO.         │
│  Write to named pipe via 8-byte framing protocol.    │
│                                                      │
│  Interface (trait):  AudioSource                     │
│  Output contract:    PcmFrame | ControlEvent         │
│  Real impl:          XenyxAudioSource                │
│  Mock impl:          MockAudioSource (440Hz sine)    │
└──────────────────┬───────────────────────────────────┘
                   │  \\.\pipe\reanimatefm
┌──────────────────▼───────────────────────────────────┐
│  TIER 2 — Signal Processing                           │
│  Language: TypeScript (Node.js)                      │
│  Location: mcp-server/src/features/                  │
│                                                      │
│  Responsibility:                                     │
│  Parse pipe, buffer frames, extract audio features,  │
│  build structured AI prompt.                         │
│                                                      │
│  Interfaces:   PipeReader, FeatureExtractor          │
│  Input:        PcmFrame | ControlEvent               │
│  Output:       SongGenerationPrompt                  │
│  Real impls:   RealPipeReader, RealFeatureExtractor  │
│  Mock impls:   MockPipeReader, MockFeatureExtractor  │
└──────────────────┬───────────────────────────────────┘
                   │  SongGenerationPrompt (JSON)
┌──────────────────▼───────────────────────────────────┐
│  TIER 3 — AI Generation & Output                      │
│  Language: TypeScript (Node.js) + Python (ACE-Step)  │
│  Location: mcp-server/src/adapters/ + output/        │
│                                                      │
│  Responsibility:                                     │
│  Call ACE-Step API, poll for completion, encode MP3. │
│                                                      │
│  Interfaces:   SongGenerationAdapter, Mp3Encoder     │
│  Input:        SongGenerationPrompt                  │
│  Output:       AudioTrackArtifact + {jobId}.mp3      │
│  Real impls:   AceStepAdapter, FfmpegMp3Encoder      │
│  Mock impls:   MockSongGenerationAdapter             │
└──────────────────────────────────────────────────────┘
```

**Mockability rule:** Every real implementation has a mock counterpart behind the same interface. `ServiceFactory.ts` wires real vs mock based on `REANIMATEFM_MODE`. Setting `REANIMATEFM_MODE=simulate` replaces all three tiers with mocks — the full pipeline runs with no hardware, no GPU, and no API key.

---

## 5. Component Reference

### 5.1 reanimate-capture (Rust CLAP Plugin)

| File | Purpose |
|---|---|
| `src/lib.rs` | Plugin entry point, wire protocol constants (`PIPE_MAGIC`, `PIPE_TYPE_PCM`, `PIPE_TYPE_CONTROL`) |
| `src/audio_source.rs` | `AudioSource` trait — mockable interface for all audio capture |
| `src/ring_buffer.rs` | Lock-free SPSC ring buffer — isolates ASIO callback from pipe writes |
| `src/xenyx_source.rs` | ASIO callback handler — pushes to ring buffer, spawns pipe writer thread |
| `src/mock_source.rs` | Deterministic 440Hz sine tone generator for simulate mode |
| `src/pipe_writer.rs` | 8-byte framing protocol writer — `write_pcm_frame()` + `write_control_event()` |
| `src/control_events.rs` | `ControlEvent` and `ControlKind` types with serde_json serialization |

**Key design decision:** The ASIO callback is real-time and runs at interrupt priority. No syscalls (including pipe writes) are allowed inside it. The `SpscRingBuffer` lets the callback push frames in nanoseconds while a separate thread handles the actual pipe I/O. This was flagged by the DivaSwarm Skeptic as a P0 issue and implemented as the first fix.

### 5.2 reanimatefm-mcp-server (Node.js / TypeScript)

**Types layer** (`src/types/`)

| File | Exports |
|---|---|
| `audio.ts` | `PcmFrame`, `ControlEvent`, `MixerState`, `AnalogSignalFrame`, wire constants |
| `prompt.ts` | `SongGenerationPrompt`, `SongGenerationPromptSchema` (Zod), `VisualizerFrame` |
| `artifact.ts` | `AudioTrackArtifact`, `JobStatus` |

**Features layer** (`src/features/`)

| File | Purpose |
|---|---|
| `PipeReader.ts` | Interface + type guards (`isPcmFrame`, `isControlEvent`) |
| `RealPipeReader.ts` | Named pipe client, 8-byte frame parser, magic re-sync on corruption |
| `MockPipeReader.ts` | Synthetic stereo sine tone, 10ms delivery cadence |
| `FrameBuffer.ts` | Sliding window buffer — `append()`, `isFull()`, `flatten()` to Int16Array |
| `FeatureExtractor.ts` | Interface |
| `RealFeatureExtractor.ts` | RMS dBFS, BPM autocorrelation, YIN pitch, DFT band energy |
| `MockFeatureExtractor.ts` | Returns hardcoded `AnalogSignalFrame` instantly |
| `PromptBuilder.ts` | Signal features → style hints → English prompt + base64 WAV clip |

**Adapters layer** (`src/adapters/`)

| File | Purpose |
|---|---|
| `SongGenerationAdapter.ts` | Interface — `connect`, `generate`, `pollStatus`, `downloadResult`, `disconnect` |
| `AceStepAdapter.ts` | ACE-Step 1.5 REST client + child process manager (spawn → health-check → restart) |
| `MockSongGenerationAdapter.ts` | Returns silence WAV in <100ms, no network |

**Output layer** (`src/output/`)

| File | Purpose |
|---|---|
| `Mp3Encoder.ts` | Interface |
| `FfmpegMp3Encoder.ts` | fluent-ffmpeg wrapper — 320kbps stereo, WAV→MP3 |
| `ArtifactStore.ts` | In-memory + filesystem artifact registry — `create`, `update`, `get`, `list` |
| `JobRunner.ts` | Orchestrates Tier 2→3 — extracts features, builds prompt, calls adapter, encodes MP3 |

**Process layer** (`src/process/`)

| File | Purpose |
|---|---|
| `PipelineManager.ts` | Main read loop — dispatches PcmFrames to buffer, ControlEvents to MixerState, triggers JobRunner |
| `ServiceFactory.ts` | Wires all services — real vs mock selected by `config.mode` |

**Handlers** (`src/handlers/`)

| File | MCP Tool |
|---|---|
| `start.ts` | `reanimatefm/start` |
| `stop.ts` | `reanimatefm/stop` |
| `status.ts` | `reanimatefm/status` |
| `list.ts` | `reanimatefm/list` |
| `download.ts` | `reanimatefm/download` |

**Server** (`src/server.ts`, `src/index.ts`)  
Registers all tools with the `McpServer` from `@modelcontextprotocol/sdk`. Exposes via stdio transport for Kiro IDE.

### 5.3 reanimatefm-visualizer (Rust, egui + wgpu)

| File | Purpose |
|---|---|
| `src/main.rs` | eframe bootstrap — 960×640 window, wgpu renderer, 20fps repaint |
| `src/audio/mod.rs` | `VisualizerFrame`, `VisualizerState` (rolling history), `ArtifactSummary` |
| `src/ipc/mod.rs` | `VisualizerPoller` — HTTP poll `localhost:3722/visualizer/latest` every 100ms |
| `src/ui/mod.rs` | Full dashboard: VU meter · waveform strip · EQ bars · RMS history · job panel · artifact list |

**Dashboard panels:**
- **VU Meter** — vertical bar colored green/yellow/red based on dBFS level
- **Waveform strip** — egui_plot Line of last 512 samples, cyan
- **EQ bars** — BarChart: Low (red) / Mid (green) / High (blue) normalized energy
- **RMS history** — 5-second rolling Line plot, orange
- **Job status** — bordered panel: ⏳ QUEUED · ⚡ GENERATING · ✅ READY · ❌ FAILED
- **Artifact list** — horizontal scroll of completed MP3 cards with status, job ID, duration

### 5.4 ACE-Step 1.5 (External, Python)

| Property | Value |
|---|---|
| Location | `acestep/` (git clone of `github.com/ace-step/ACE-Step-1.5`) |
| License | MIT |
| Start command | `.\acestep\start_api_server.bat` or `uv run acestep-api` |
| API port | `localhost:8001` |
| Key capability | Audio-to-audio generation — accepts a WAV reference clip + text prompt |
| GPU requirement | 4GB+ VRAM (CUDA 12.8) for fast generation; CPU fallback available |
| Model download | Automatic on first run (~2–10 GB) |

---

## 6. Code Location Map

```
DJlog-ReAnimateFM/
│
├── .kiro/                              Kiro IDE configuration
│   ├── steering/
│   │   ├── architecture.md            Three-tier boundary rules
│   │   └── resurrection-rules.md      Mockability + simulation mode rules
│   ├── specs/analog-ai-synth/
│   │   ├── requirements.md            EARS-format acceptance criteria (8 FRs, 6 NFRs)
│   │   ├── design.md                  Module map, sequence diagrams, interface contracts
│   │   └── tasks.md                   8-phase task breakdown (40 tasks)
│   ├── agents/
│   │   ├── hardware-bridge-architect.md  Rust/ASIO scoped agent
│   │   └── ai-music-integrator.md        ACE-Step/MCP scoped agent
│   ├── hooks/
│   │   ├── on-save-typecheck.md       tsc --noEmit on every .ts save
│   │   └── on-spec-task-complete.md   Appends to DEVPOST_NOTES.md
│   └── settings/
│       └── mcp.json                   MCP server registration for Kiro IDE
│
├── clap-plugin/                        Rust — CLAP plugin for transit DAW
│   ├── Cargo.toml
│   └── src/
│       ├── lib.rs                      Entry point + wire protocol constants
│       ├── audio_source.rs             AudioSource trait
│       ├── ring_buffer.rs              Lock-free SPSC (ASIO safety)
│       ├── xenyx_source.rs             ASIO → ring buffer → pipe thread
│       ├── mock_source.rs              440Hz sine (simulate mode)
│       ├── pipe_writer.rs              8-byte framing protocol writer
│       └── control_events.rs           ControlEvent types
│
├── mcp-server/                         Node.js / TypeScript — MCP server
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts                    Entry point
│   │   ├── server.ts                   McpServer + tool registration
│   │   ├── config.ts                   Environment config
│   │   ├── types/
│   │   │   ├── audio.ts                PcmFrame, AnalogSignalFrame, MixerState
│   │   │   ├── prompt.ts               SongGenerationPrompt + Zod schema
│   │   │   └── artifact.ts             AudioTrackArtifact, JobStatus
│   │   ├── features/
│   │   │   ├── PipeReader.ts           Interface
│   │   │   ├── RealPipeReader.ts       Named pipe + frame parser
│   │   │   ├── MockPipeReader.ts       Synthetic frames
│   │   │   ├── FrameBuffer.ts          4s sliding window
│   │   │   ├── FeatureExtractor.ts     Interface
│   │   │   ├── RealFeatureExtractor.ts RMS / BPM / pitch / bands
│   │   │   ├── MockFeatureExtractor.ts Hardcoded frame
│   │   │   └── PromptBuilder.ts        Signal → AI prompt
│   │   ├── adapters/
│   │   │   ├── SongGenerationAdapter.ts   Interface
│   │   │   ├── AceStepAdapter.ts          REST client + process manager
│   │   │   └── MockSongGenerationAdapter.ts  <100ms mock
│   │   ├── output/
│   │   │   ├── Mp3Encoder.ts           Interface
│   │   │   ├── FfmpegMp3Encoder.ts     fluent-ffmpeg 320kbps
│   │   │   ├── ArtifactStore.ts        Registry (memory + disk)
│   │   │   └── JobRunner.ts            Tier 2→3 orchestrator
│   │   ├── process/
│   │   │   ├── PipelineManager.ts      Main read loop
│   │   │   └── ServiceFactory.ts       Real vs mock wiring
│   │   └── handlers/
│   │       ├── start.ts
│   │       ├── stop.ts
│   │       ├── status.ts
│   │       ├── list.ts
│   │       └── download.ts
│   └── tests/
│       ├── FeatureExtractor.pbt.test.ts   PBT-1: Analog Bounds Invariant
│       └── PromptBuilder.pbt.test.ts      PBT-2: Prompt Determinism Invariant
│
├── visualizer/                         Rust — egui + wgpu dashboard
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs                     eframe bootstrap
│       ├── audio/mod.rs                VisualizerFrame, VisualizerState
│       ├── ipc/mod.rs                  HTTP poller (100ms, port 3722)
│       └── ui/mod.rs                   Full dashboard layout
│
├── acestep/                            ACE-Step 1.5 (cloned, uv sync complete)
│   └── start_api_server.bat            Start ACE-Step on localhost:8001
│
├── output/
│   └── artifacts/                      Generated MP3 files land here
│
├── docs/                               Hardware specs, API references
├── README.md                           Project overview
├── INSTALL.md                          Step-by-step install and run guide
├── DEVPOST_NOTES.md                    Kiroween submission write-up
├── THE_PULSE.md                        DivaSwarm project state tracker
└── LICENSE                             Apache 2.0
```

---

## 7. Data Contracts

These are the types that flow between tiers. All must be respected at every boundary.

### PcmFrame
```typescript
interface PcmFrame {
  samples: Int16Array;   // 1024 values: stereo interleaved L0,R0,L1,R1...
  timestampMs: number;
  sequenceId: number;
}
```

### ControlEvent
```typescript
interface ControlEvent {
  timestampMs: number;
  kind: 'GainChange' | 'EqChange' | 'PhantomPower' | 'Compressor';
  channel: 1 | 2;
  value: number;         // normalized 0.0–1.0
}
```

### MixerState
```typescript
interface MixerState {
  gainChannel1: number;    // 0.0–1.0
  gainChannel2: number;    // 0.0–1.0
  eqLow: number;           // 0.0–1.0  (80 Hz)
  eqMid: number;           // 0.0–1.0  (2.5 kHz)
  eqHigh: number;          // 0.0–1.0  (12 kHz)
  compressorActive: boolean;
  phantomPower: boolean;
}
```

### AnalogSignalFrame
```typescript
interface AnalogSignalFrame {
  timestampMs: number;
  sequenceId: number;
  rmsDb: number;           // dBFS  [-96, 0]
  bpmEstimate: number;     // BPM   [60, 200] or 0
  dominantPitchHz: number; // Hz    [0, 20000]
  bandEnergyLow: number;   // 80Hz  [0.0, 1.0]
  bandEnergyMid: number;   // 2.5kHz [0.0, 1.0]
  bandEnergyHigh: number;  // 12kHz [0.0, 1.0]
  mixerState: MixerState;
}
```
**PBT Invariant:** Every numeric field must be finite and within its stated range for any PCM input including silence, clipping (±32767), and DC offset.

### SongGenerationPrompt
```typescript
interface SongGenerationPrompt {
  id: string;              // UUID v4
  createdAt: string;       // ISO 8601
  textPrompt: string;      // min length 1 — English music description
  audioClipBase64: string; // base64 WAV, 4-second stereo 48kHz
  durationSeconds: number; // 10–600
  styleHints: string[];    // min 1 element
  sourceFrame: object;     // AnalogSignalFrame passthrough
}
```
**PBT Invariant:** `SongGenerationPromptSchema.safeParse(result).success` must be `true` for any valid `AnalogSignalFrame` input.

### AudioTrackArtifact
```typescript
interface AudioTrackArtifact {
  jobId: string;
  status: 'queued' | 'generating' | 'ready' | 'failed';
  promptId: string;
  mp3Path: string | null;
  mp3SizeBytes: number | null;
  durationSeconds: number | null;
  createdAt: string;
  completedAt: string | null;
  aceStepGenerationId: string | null;
  error: string | null;
}
```

---

## 8. Wire Protocol

The named pipe carries two message types multiplexed on a single stream, distinguished by an 8-byte header.

```
Byte offset   Size     Field
────────────  ───────  ─────────────────────────────────────────
0–3           4 bytes  Magic: 0x52454E4D  (ASCII "RENM")
4             1 byte   Type:  0x00 = PCM frame
                              0x01 = Control event JSON
5–7           3 bytes  Length: payload size in bytes (big-endian uint24)
8–(8+N-1)     N bytes  Payload
```

**PCM Payload** (type `0x00`, length = 2064 bytes):
```
Bytes  0–7    timestamp_ns  (big-endian u64)
Bytes  8–15   sequence      (big-endian u64)
Bytes  16–2063  samples     (1024 × i16 big-endian, stereo interleaved)
```

**Control Payload** (type `0x01`, variable length):  
UTF-8 JSON encoding of `ControlEvent`.

**Resync:** If the Node.js reader encounters bytes at the start of a frame that do not match the magic value, it scans forward in the buffer for the next occurrence of `0x52 0x45 0x4E 0x4D` before attempting to parse again. This handles partial writes and reconnection without crashing.

---

## 9. MCP Tool Surface

These are the five tools the server exposes to Kiro IDE and any MCP-compatible client.

| Tool | Input | Output | Description |
|---|---|---|---|
| `reanimatefm/start` | `{}` | `AudioTrackArtifact` | Begin pipeline — connects to pipe, starts ACE-Step, returns queued artifact |
| `reanimatefm/stop` | `{}` | `{ stopped: boolean }` | Halt capture, finish in-flight generation |
| `reanimatefm/status` | `{ jobId: string }` | `AudioTrackArtifact` | Current state of a generation job |
| `reanimatefm/list` | `{ limit?: number }` | `{ artifacts: AudioTrackArtifact[] }` | All artifacts, reverse chronological |
| `reanimatefm/download` | `{ jobId: string }` | `{ jobId, mp3Base64, filename, sizeBytes }` | MP3 file as base64 (only when status is `ready`) |

**Transport:** stdio (default for Kiro IDE) — the MCP server reads JSON-RPC from stdin and writes to stdout.

**Visualizer endpoints** (HTTP, port 3722):
```
GET /visualizer/latest    →  VisualizerFrame (current signal snapshot)
GET /visualizer/artifacts →  ArtifactSummary[]
```

---

## 10. Visualizer Dashboard

The Rust visualizer (`visualizer/`) is a standalone native window application. It polls the MCP server's HTTP feed every 100ms and renders at 20fps via wgpu.

```
┌─────────────────────────────────────────────────────────────────────────┐
│  🎙 ReAnimate FM                    ● LIVE              BPM: 120        │
├──────────────┬──────────────────────────────┬──────────────────────────┤
│              │  WAVEFORM                    │  RMS HISTORY (5s)        │
│  VU METER    │  ─────────────────────────── │  ─────────────────────── │
│              │  ∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿  │                          │
│  █████████   │                              │  ───────────────────     │
│  █████████   │  EQ BANDS                    │                          │
│  ████████    │  ██  ██  ██                  │  JOB STATUS              │
│  ██████      │  ██  ██                      │  ┌─────────────────────┐ │
│  ████        │  Low Mid Hi                  │  │  ⚡ GENERATING       │ │
│              │                              │  └─────────────────────┘ │
│  -18.0 dBFS  │                              │                          │
├──────────────┴──────────────────────────────┴──────────────────────────┤
│  Generated Tracks                                                       │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐                        │
│  │ ✅ ready   │  │ ⚡ generat │  │ ⏳ queued  │                        │
│  │ a1b2c3...  │  │ d4e5f6...  │  │ g7h8i9...  │                        │
│  │ 30.0s      │  │            │  │            │                        │
│  └────────────┘  └────────────┘  └────────────┘                        │
└─────────────────────────────────────────────────────────────────────────┘
```

**Components:**
- **Top bar** — connection status (green ● LIVE / red ● OFFLINE), current BPM
- **VU Meter** — vertical bar, green < 70% · yellow 70–90% · red > 90% of -96dBFS range
- **Waveform strip** — egui_plot Line, last 512 samples, cyan (#64C8FF)
- **EQ bars** — BarChart: Low (red), Mid (green), High (blue), normalized 0–1
- **RMS history** — 5-second rolling Line, orange (#FFB432)
- **Job status** — bordered panel with colored status text
- **Artifact scroll** — horizontal scroll of MP3 cards, bottom panel

---

## 11. Run Modes

### Simulate Mode
```
REANIMATEFM_MODE=simulate
```
All three tiers use mock implementations:
- `MockPipeReader` generates a 440Hz stereo sine tone
- `MockFeatureExtractor` returns a hardcoded `AnalogSignalFrame`
- `MockSongGenerationAdapter` returns a 1-second silence WAV in <100ms

The full pipeline runs end-to-end producing a real MP3 in `output/artifacts/`.  
**No hardware, no GPU, no API key required.**

### Real Mode
```
REANIMATEFM_MODE=real  (default)
```
All three tiers use real implementations:
- `RealPipeReader` connects to `\\.\pipe\reanimatefm`
- `RealFeatureExtractor` computes actual audio features
- `AceStepAdapter` calls ACE-Step 1.5 on `localhost:8001`

Requires: transit DAW running with the CLAP plugin loaded, Behringer Xenyx Q802USB connected, ACE-Step started.

---

## 12. Environment Variables

| Variable | Default | Description |
|---|---|---|
| `REANIMATEFM_MODE` | `real` | `simulate` or `real` |
| `ACESTEP_URL` | `http://localhost:8001` | ACE-Step API server base URL |
| `ACESTEP_CMD` | `uv run acestep-api` | Command to start ACE-Step (auto-managed by `AceStepAdapter`) |
| `REANIMATEFM_PIPE` | `\\.\pipe\reanimatefm` | Windows named pipe path |
| `OUTPUT_DIR` | `./output/artifacts` | MP3 output directory |
| `MCP_PORT` | `3721` | MCP SSE transport port |
| `VIZ_PORT` | `3722` | Visualizer HTTP feed port |

---

## 13. Build Status

| Component | Command | Result | Notes |
|---|---|---|---|
| MCP Server deps | `npm install --legacy-peer-deps` | ✅ 383 packages | |
| TypeScript | `tsc --noEmit` | ✅ Zero errors | Fixed TS2589 via `LooseMcpServer` cast |
| CLAP Plugin | `cargo build` | ✅ PASS | 1 dead_code warning (harmless) |
| Visualizer | `cargo build` | ✅ PASS | 3 dead_code warnings (harmless) |
| ACE-Step deps | `uv sync` | ✅ Complete | PyTorch CUDA 12.8 downloaded |
| GPU | — | ⚠️ Intel Iris only | No CUDA GPU — simulate mode is demo path |

---

## 14. Kiro Feature Usage

### Specs (`.kiro/specs/analog-ai-synth/`)
Three sequential artifacts generated before any implementation began:
1. `requirements.md` — EARS-format acceptance criteria covering all 8 functional requirements, 6 NFRs, and 8 acceptance criteria
2. `design.md` — full module map, sequence diagram, interface contracts, PBT specifications, wire protocol definition
3. `tasks.md` — 40 granular tasks across 8 phases, all scoped to stubs/interfaces first

### Steering (`.kiro/steering/`)
Two persistent documents loaded by every agent and every surface:
- `architecture.md` — defines the strict three-tier boundary, all data contracts, technology rationale
- `resurrection-rules.md` — 7 rules covering mockability, simulation mode, PBT invariants, wire protocol, and git hygiene

### Custom Agents (`.kiro/agents/`)
- `hardware-bridge-architect` — scoped to `clap-plugin/` and pipe reading, enforces ASIO real-time safety, owns the wire protocol
- `ai-music-integrator` — scoped to `adapters/` and `output/`, enforces adapter interface, owns ACE-Step lifecycle

### Hooks (`.kiro/hooks/`)
- `on-save-typecheck` — fires on every `.ts` save, runs `tsc --noEmit`, verifies mock parity
- `on-spec-task-complete` — fires on spec task completion, appends timestamped entry to `DEVPOST_NOTES.md`

### MCP Configuration (`.kiro/settings/mcp.json`)
- `reanimatefm` — the server itself registered as an MCP server (starts in simulate mode by default)
- `filesystem` — exposes `docs/` and `output/` to agents for hardware spec lookup and artifact inspection

### DivaSwarm Integration
Loaded from `github.com/salvation06/DivaSwarm` (MIT, v7.4.0). Ran `diva:` audit mode:
- **Architect** traced the full signal chain, identified 3 high-risk boundaries
- **Skeptic** raised 4 concrete objections (ASIO syscall, ACE-Step lifecycle, MusicGen license, pipe framing)
- **Believer** provided working mitigations for all 4
- **Diva** scored 7.5/10, prescribed exact fixes — all 4 implemented before scaffolding continued

---

## 15. Task Completion Status

| Phase | Tasks | Status |
|---|---|---|
| Phase 1 — Rust CLAP Plugin | T1.1–T1.7 | ✅ Stubs complete |
| Phase 2 — MCP Server Types | T2.1–T2.7 | ✅ Complete |
| Phase 3 — Mock Providers | T3.1–T3.4 | ✅ Complete |
| Phase 4 — Feature Extraction | T4.1–T4.5 | ✅ Stubs + PBT harnesses complete |
| Phase 5 — AI Adapter & Output | T5.1–T5.5 | ✅ Stubs complete |
| Phase 6 — MCP Tool Surface | T6.1–T6.5 | ✅ Complete |
| Phase 7 — Rust Visualizer | T7.1–T7.8 | ✅ Complete |
| Phase 8 — Integration & Submit | T8.1–T8.5 | 🔄 In progress |

**Remaining before submission:**
- T8.1 — End-to-end simulate mode test producing real MP3
- T8.2 — Visualizer live connection verification
- T8.3 — Final `.kiro/` commit check
- T8.4 — `DEVPOST_NOTES.md` submission summary finalization
- T8.5 — `v1.0.0` tag + GitHub release

---

*Generated: DJlog — ReAnimate FM · Kiroween 2026 · Apache 2.0*
