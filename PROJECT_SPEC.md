# DJlog — ReAnimate FM
## Project Specification & Technical Reference

> **Kiroween 2026 — Resurrection Category**  
> Built with Kiro IDE · DivaSwarm v7.4.0 · ACE-Step 1.5 · transit DAW · egui + wgpu  
> License: Apache 2.0

> **Status (2026-12-03 audit + rebuild):** the code reviewer, QA and skeptic agents audited the stubs, and every blocker was rebuilt and re-verified. See [§13 Build Status](#13-build-status) for evidence and [§15](#15-task-completion-status) for what remains. Claims in this document reflect **tested** behavior unless marked ⚠️.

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
│   • Phantom power · Compressor · Gain knobs (analog — not on USB)   │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ USB (ASIO / WASAPI)
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    TIER 1 — Hardware Ingestion (Rust)                │
│                                                                     │
│   reanimate-capture CLAP plugin (any CLAP host, e.g. transit)       │
│     or reanimate-feed.exe (WASAPI via cpal, no DAW)                 │
│       • audio callback → lock-free SPSC ring buffer                 │
│       • Pipe writer thread drains ring buffer                       │
│       • Pipe CLIENT, reconnects every 500 ms                        │
│       • Named pipe: \\.\pipe\reanimatefm                           │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ Windows Named Pipe
                           │ 8-byte framing protocol
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    TIER 2 — Signal Processing (Node.js / TS)         │
│                                                                     │
│   RealPipeReader (pipe SERVER) → LiveAnalyzer + 4 s FrameBuffer    │
│   RealFeatureExtractor:                                             │
│   • RMS level (dBFS)        • BPM via onset autocorrelation        │
│   • Dominant pitch (Hz)     • 3-band energy (normalized 0–1)       │
│   • MixerState snapshot (defaults; Q802USB has no digital knobs)   │
│   PromptBuilder:                                                    │
│   • Derives style hints from signal analysis                        │
│   • Assembles English text prompt                                   │
│   • Attaches the 4-second capture as a WAV reference clip          │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ SongGenerationPrompt (JSON)
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    TIER 3 — AI Generation (Node.js / Python)         │
│                                                                     │
│   AceStepAdapter → ACE-Step 1.5 REST API (ACESTEP_URL)             │
│   • POST /release_task (multipart, ref_audio = capture WAV)        │
│   • Poll POST /query_result every 5 s (0 run / 1 ok / 2 fail)      │
│   • GET /v1/audio?path=… on completion                             │
│   FfmpegMp3Encoder (bundled ffmpeg) → 320 kbps stereo MP3          │
│   ArtifactStore  → output/artifacts/{jobId}.mp3                    │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ MCP stdio  ·  HTTP feed 127.0.0.1:3722
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    OUTPUT LAYER                                      │
│                                                                     │
│   Kiro IDE  — reanimatefm_* MCP tools                              │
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
  The mixer's USB codec delivers 16-bit / 48 kHz stereo to Windows.
  Either (a) a CLAP host (transit, Bitwig, REAPER…) runs the
  reanimate-capture plugin, whose process() callback receives each
  host buffer (any size), or (b) reanimate-feed.exe captures the
  device directly via WASAPI (cpal) — no DAW needed.

Step 3  ──────────────────────────────────────────────────────────────
  [Audio callback — zero alloc, no syscalls, no locks]
  A FrameAccumulator re-chunks host buffers into exact 512-frame
  stereo PcmFrames and pushes them into a lock-free SPSC ring buffer.

Step 4  ──────────────────────────────────────────────────────────────
  [Pipe writer thread — separate from the audio thread]
  Connects to \\.\pipe\reanimatefm as a CLIENT (retry every 500 ms,
  reconnects after breaks), stamps wall-clock timestamp_ms and writes
  each frame with the 8-byte framing protocol:
    magic(4) | type(1) | length(3) | payload(N)

Step 5  ──────────────────────────────────────────────────────────────
  RealPipeReader (Node.js) is the pipe SERVER (net.Server.listen).
  It parses headers, validates magic + max length, re-syncs on
  corruption, and keeps a bounded queue (~20 s).

Step 6  ──────────────────────────────────────────────────────────────
  PipelineManager's always-on monitor loop dispatches messages:
  • PcmFrame  →  LiveAnalyzer (visualizer feed, every ~100 ms)
               →  FrameBuffer  (only while a capture is requested)
  • ControlEvent  →  MixerState

Step 7  ──────────────────────────────────────────────────────────────
  reanimatefm_start (or the dashboard's Generate button) clears the
  FrameBuffer and captures the next 4 s of fresh audio (192,000
  stereo frames). No audio within 30 s → the job fails with a clear
  "is the capture client connected?" message.

Step 8  ──────────────────────────────────────────────────────────────
  RealFeatureExtractor.extract(frames, mixerState):
  • Converts stereo PCM → mono float32
  • Computes RMS dBFS
  • Estimates BPM: 10 ms RMS envelope → onset strength →
    autocorrelation over 60–200 BPM with an octave (half-lag) check;
    silence / steady tones → 0 (no fake tempo)
  • Estimates pitch: YIN (CMND, threshold 0.2), median of 16 windows
  • Computes 3-band FFT energy: 20–250 Hz (80 Hz shelf),
    250 Hz–6 kHz (2.5 kHz peak), 6–20 kHz (12 kHz shelf)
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
  AceStepAdapter.connect(): GET /health must answer as
  "ACE-Step API" (a foreign service on the port is reported, not
  mistaken for ACE-Step). If absent it spawns `uv run acestep-api
  --host … --port …` in acestep/ (LLM disabled by default) and waits
  up to ACESTEP_START_TIMEOUT_MS (default 15 min, first model load).

Step 11 ──────────────────────────────────────────────────────────────
  POST /release_task (multipart): prompt (style hints), lyrics
  "[Instrumental]", audio_duration, bpm, inference_steps, task_type
  text2music, ref_audio = the 4 s capture WAV.
  → { data: { task_id, status: "queued", queue_position } }

Step 12 ──────────────────────────────────────────────────────────────
  JobRunner polls POST /query_result { task_id_list: [id] } every 5 s.
  status 0 = running, 1 = succeeded, 2 = failed; transient network
  errors are retried (5x). Timeout ACESTEP_JOB_TIMEOUT_MS (30 min).

Step 13 ──────────────────────────────────────────────────────────────
  On success, result[].file holds "/v1/audio?path=…"; the adapter
  downloads it (Bearer ACESTEP_API_KEY if configured).

Step 14 ──────────────────────────────────────────────────────────────
  FfmpegMp3Encoder (bundled ffmpeg-static, or FFMPEG_PATH):
  -acodec libmp3lame -ab 320k -ac 2 -ar 48000 → {jobId}.mp3.part
  then an atomic rename to output/artifacts/{jobId}.mp3

Step 15 ──────────────────────────────────────────────────────────────
  Only now is the artifact marked "ready" (duration measured from
  the audio), and a {jobId}.json sidecar is written so the list
  survives restarts. reanimatefm_download returns base64.

Step 16 ──────────────────────────────────────────────────────────────
  The visualizer polls GET 127.0.0.1:3722/visualizer/latest every
  100 ms (live VU, waveform, EQ, BPM, pitch, capture/job state) and
  /visualizer/artifacts every second.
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

### 5.1 reanimate-capture (Rust: CLAP plugin + standalone feed)

| File | Purpose |
|---|---|
| `src/clap_entry.rs` | `#[no_mangle] clap_entry`, plugin factory, descriptor `fm.reanimate.capture`, full plugin vtable, audio-ports extension (stereo in/out) |
| `src/xenyx_source.rs` | Plugin engine: activate/deactivate (spawns/joins writer), `process_stereo()` — real-time safe |
| `src/chunker.rs` | `FrameAccumulator` — any host block size → exact 512-frame PcmFrames, no allocation |
| `src/ring_buffer.rs` | Lock-free SPSC ring buffer (heap storage) between audio thread and writer thread |
| `src/pipe_writer.rs` | Framing encoders + writer thread: pipe client, 500 ms reconnect, rate-limited logs |
| `src/control_events.rs` | `ControlEvent` (PascalCase `kind`, `timestampMs`) |
| `src/mock_source.rs` | 220 Hz tone + 120 BPM kick test signal |
| `src/bin/reanimate-feed.rs` | Standalone client: `--mock`, `--wav <file>`, `--device <name>` (WASAPI via cpal), `--list-devices`, `--pipe` |

**Key design decision:** the audio callback never allocates, locks, or makes syscalls; the SPSC ring buffer hands frames to a separate writer thread. The DLL exports exactly one symbol, `clap_entry` (verified with a PE export reader). ⚠️ Verified with a C-ABI host test, not yet inside a commercial DAW.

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
| `RealPipeReader.ts` | Named-pipe **server**, 8-byte frame parser, magic + max-length re-sync, bounded queue, reconnect-safe |
| `MockPipeReader.ts` | Wall-clock-paced 120 BPM test signal (A4 tone + kick + hats) |
| `dsp.ts` | FFT, band energy, onset-autocorrelation BPM, YIN pitch, RMS, waveform |
| `LiveAnalyzer.ts` | 4 s ring; live features every 100 ms for the visualizer |
| `FrameBuffer.ts` | Sliding window buffer — `append()`, `isFull()`, `flatten()` to Int16Array |
| `FeatureExtractor.ts` | Interface |
| `RealFeatureExtractor.ts` | Per-job features via `dsp.ts` (used in **both** modes) |
| `MockFeatureExtractor.ts` | Hardcoded frame (opt-in: `REANIMATEFM_MOCK_FEATURES=true`) |
| `PromptBuilder.ts` | Signal features → style hints → English prompt + base64 WAV clip |

**Adapters layer** (`src/adapters/`)

| File | Purpose |
|---|---|
| `SongGenerationAdapter.ts` | Interface — `connect`, `generate`, `pollStatus`, `downloadResult`, `disconnect` |
| `AceStepAdapter.ts` | ACE-Step 1.5 client (`/release_task`, `/query_result`, `/v1/audio`, multipart reference clip) + process manager (spawn in `acestep/`, health identity check, Windows tree-kill) |
| `MockSongGenerationAdapter.ts` | **Procedural synth (not AI)**: 30 s track whose tempo/key/mix follow the extracted features |

**Output layer** (`src/output/`)

| File | Purpose |
|---|---|
| `Mp3Encoder.ts` | Interface |
| `FfmpegMp3Encoder.ts` | fluent-ffmpeg + bundled ffmpeg-static — any audio → 320 kbps MP3, atomic publish |
| `VisualizerServer.ts` | HTTP feed on 127.0.0.1:3722 + guarded `POST /control/start|stop` |
| `ArtifactStore.ts` | Artifact registry with `{jobId}.json` sidecars (survives restarts) |
| `JobRunner.ts` | Orchestrates Tier 2→3 — extracts features, builds prompt, calls adapter, encodes MP3 |

**Process layer** (`src/process/`)

| File | Purpose |
|---|---|
| `PipelineManager.ts` | Always-on monitor loop (never spins), capture requests, one job at a time, cancel, capture timeout |
| `ServiceFactory.ts` | Wires all services — real vs mock selected by `config.mode` |

**Handlers** (`src/handlers/`)

| File | MCP Tool |
|---|---|
| `start.ts` | `reanimatefm_start` |
| `stop.ts` | `reanimatefm_stop` |
| `status.ts` | `reanimatefm_status` |
| `list.ts` | `reanimatefm_list` |
| `download.ts` | `reanimatefm_download` |
| `server.ts` (inline) | `reanimatefm_live` |

`src/demo.ts`: standalone mode (no MCP client) for driving the dashboard's Generate/Stop buttons.

**Server** (`src/server.ts`, `src/index.ts`)  
Registers all tools with the `McpServer` from `@modelcontextprotocol/sdk`. Exposes them over stdio for Kiro IDE. **All logging goes to stderr**: stdout carries only JSON-RPC (verified: 0 non-JSON lines).

### 5.3 reanimatefm-visualizer (Rust, egui + wgpu)

| File | Purpose |
|---|---|
| `src/main.rs` | eframe bootstrap — 960×640 window, wgpu renderer, 20fps repaint |
| `src/audio/mod.rs` | `VisualizerFrame`, `VisualizerState` (rolling history), `ArtifactSummary` |
| `src/ipc/mod.rs` | `VisualizerPoller`: polls `/visualizer/latest` (100 ms) and `/visualizer/artifacts` (1 s), and sends Generate/Stop commands |
| `src/ui/mod.rs` | Dashboard (forced dark theme): VU · waveform · EQ bars · BPM/pitch · Generate/Stop · job panel with capture progress · track cards with ▶ Play |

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
| Location | `acestep/` (vendored uv project, `github.com/ace-step/ACE-Step-1.5`) |
| License | MIT |
| Start command | auto-spawned by the adapter: `uv run acestep-api --host 127.0.0.1 --port <from ACESTEP_URL>` (cwd `acestep/`) |
| API | `POST /release_task`, `POST /query_result`, `GET /v1/audio?path=`, `GET /health` |
| Reference audio | 4 s capture WAV sent as multipart `ref_audio` |
| Hardware | CUDA GPU recommended. CPU-only measurements: see INSTALL.md → *ACE-Step status* |
| Port note | On the dev machine, 8001 is taken by another service; use `ACESTEP_URL=http://127.0.0.1:8011` |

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
Bytes  0–7    timestamp_ms  (big-endian u64, UNIX wall clock, stamped by the writer thread)
Bytes  8–15   sequence      (big-endian u64)
Bytes  16–2063  samples     (1024 × i16 big-endian, stereo interleaved)
```

**Control Payload** (type `0x01`, variable length):  
UTF-8 JSON encoding of `ControlEvent`.

**Roles:** the Node server creates the pipe and listens. The plugin or feed connects as a client and reconnects every 500 ms.

**Resync:** If the Node.js reader encounters bytes at the start of a frame that do not match the magic value (or that declare a payload over 64 KB), it scans forward in the buffer for the next occurrence of `0x52 0x45 0x4E 0x4D` before attempting to parse again. This handles partial writes and reconnection without crashing.

---

## 9. MCP Tool Surface

Six tools. The names use `_` because MCP clients reject `/` in tool names.

| Tool | Input | Output | Description |
|---|---|---|---|
| `reanimatefm_start` | `{}` | `{ jobId, status: "capturing" }` | Capture the next 4 s, then generate. Refused while another job is in progress |
| `reanimatefm_stop` | `{}` | `{ stopped, cancelledJobId }` | Cancel the in-flight capture or generation (ACE-Step stays warm) |
| `reanimatefm_status` | `{ jobId?: string }` | `AudioTrackArtifact` | Job state including features, prompt, engine, and progress message. Defaults to the latest job |
| `reanimatefm_list` | `{ limit?: number }` | `{ artifacts: AudioTrackArtifact[] }` | Newest first, persisted across restarts |
| `reanimatefm_download` | `{ jobId: string }` | `{ jobId, mp3Base64, filename, sizeBytes }` | MP3 as base64 (only when `ready`) |
| `reanimatefm_live` | `{}` | `VisualizerFrame` (no waveform) | Live level / BPM / pitch / bands / capture connection |

Job lifecycle: `capturing → queued → generating → ready | failed`.

**Visualizer HTTP feed** (127.0.0.1:3722, a separate channel from MCP):
```
GET  /visualizer/latest      → VisualizerFrame
GET  /visualizer/artifacts   → ArtifactSummary[]
GET  /artifacts/{jobId}.mp3  → audio/mpeg
POST /control/start | /control/stop   (header X-ReAnimate: 1, so browsers can't trigger it cross-origin)
GET  /health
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
- **Top bar** — server/capture state (● LIVE · SIMULATE|REAL / ● NO AUDIO / ● SERVER OFFLINE), BPM, pitch
- **Controls** — ⏺ Generate / ■ Stop (POST /control/*), job panel with capture progress bar
- **VU Meter** — −60…0 dBFS; green < −18 · yellow < −6 · red above
- **Waveform strip** — egui_plot Line, last 512 samples, cyan (#64C8FF)
- **EQ bars** — BarChart: Low (red), Mid (green), High (blue), normalized 0–1
- **RMS history** — 5-second rolling Line, orange (#FFB432)
- **Job status** — bordered panel with colored status text
- **Artifact scroll** — MP3 cards (status, duration, BPM, engine, ▶ Play opens the file)

---

## 11. Run Modes

| Mode | Input | Features | Generator | Command |
|---|---|---|---|---|
| **simulate** | `MockPipeReader`: synthetic 120 BPM signal | real DSP | `simulate-synth` procedural synth (**not AI**) | `npm run demo` (dashboard) / `npm run simulate` (MCP) |
| **real** | named pipe ← CLAP plugin or `reanimate-feed` | real DSP | ACE-Step 1.5 | `npm run demo:real` / `npm start` |
| **real + mock generator** | named pipe | real DSP | procedural synth | `REANIMATEFM_GENERATOR=mock` |

No hardware? `reanimate-feed --mock` (or `--wav file.wav`) feeds the real pipe path. `--device "USB Audio CODEC"` captures the Q802USB directly without a DAW.

---

## 12. Environment Variables

| Variable | Default | Description |
|---|---|---|
| `REANIMATEFM_MODE` | `real` | `simulate` or `real` |
| `REANIMATEFM_GENERATOR` | `mock` in simulate, `acestep` in real | Override the generator |
| `REANIMATEFM_MOCK_FEATURES` | `false` | Use the hardcoded feature frame |
| `REANIMATEFM_PIPE` | `\\.\pipe\reanimatefm` | Named pipe path |
| `ACESTEP_URL` | `http://127.0.0.1:8001` | ACE-Step base URL (the port is also passed to the spawned server) |
| `ACESTEP_CMD` | `uv run acestep-api` | Start command (run in `ACESTEP_DIR`) |
| `ACESTEP_DIR` | `acestep` (repo-relative) | ACE-Step uv project |
| `ACESTEP_API_KEY` | — | Bearer token if ACE-Step runs with an API key |
| `ACESTEP_START_TIMEOUT_MS` | `900000` | Max wait for ACE-Step health on spawn |
| `ACESTEP_JOB_TIMEOUT_MS` | `1800000` | Max generation time |
| `ACESTEP_STEPS` | `8` | Diffusion inference steps |
| `ACESTEP_USE_REFERENCE` | `true` | Upload the 4 s capture as `ref_audio` |
| `ACESTEP_INIT_LLM` | `false` (when spawned) | Load ACE-Step's 5 Hz LM |
| `GENERATION_SECONDS` | `30` | Generated track length |
| `CAPTURE_TIMEOUT_MS` | `30000` | Fail a capture that gets no audio |
| `OUTPUT_DIR` | `output/artifacts` (repo-relative) | MP3 and sidecar output |
| `VIZ_PORT` | `3722` | Visualizer HTTP feed (127.0.0.1 only) |
| `FFMPEG_PATH` | bundled `ffmpeg-static` | ffmpeg override |
| `REANIMATEFM_VIZ_URL` (visualizer) | `http://127.0.0.1:3722` | Feed URL for the Rust dashboard |

---

## 13. Build Status

Verified 2026-12-03 on the dev machine (Windows 10, Node 24, Intel Iris, no CUDA).

| Check | Result |
|---|---|
| `tsc --noEmit` | ✅ 0 errors |
| `npm test` (jest) | ✅ **17/17**: PBT-1 bounds, PBT-2 prompt, DSP (silence → 0 BPM, 440/110 Hz pitch, bands, 120 BPM with no octave error), pipe server (split frames, garbage resync, reconnect, no spin), simulate E2E (capture → MP3 → HTTP feed, stop/cancel) |
| `cargo test` (clap-plugin) | ✅ **13/13**: ring buffer, framing bytes, chunker, control JSON, C-ABI host drive |
| `cargo build --release` (plugin, visualizer) | ✅ 0 warnings |
| DLL exports | ✅ exactly `clap_entry` |
| MCP stdio | ✅ 6 tools, start → ready in ~10 s, 0 non-JSON stdout lines, clean exit on stdin close |
| Real mode over the pipe | ✅ `reanimate-feed --mock` → server → 30 s MP3 in 8.3 s, disconnect detected |
| `reanimate-feed --device` | ✅ 93–95 frames/s from a laptop mic (WASAPI). ⚠️ Q802USB not yet connected |
| ACE-Step 1.5 on CPU | ✅ Real pipeline (feed → pipe → features → ACE-Step → MP3), 10 s track at 4 steps in **188 s**; 30 s at 8 steps ≈ 6 min (ACE-Step alone) |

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

| Phase | Status |
|---|---|
| 1 — Rust CLAP plugin | ✅ Real `clap_entry` plugin + `reanimate-feed`; ⚠️ not yet loaded in a commercial DAW |
| 2 — MCP server types | ✅ |
| 3 — Mock providers | ✅ Paced synthetic input, procedural synth generator |
| 4 — Feature extraction | ✅ Rewritten (FFT / onset-ACF / YIN), tested |
| 5 — AI adapter and output | ✅ Adapter rewritten against the real ACE-Step API; bundled ffmpeg |
| 6 — MCP tool surface | ✅ 6 tools, stdio-clean |
| 7 — Rust visualizer | ✅ Live feed, controls, track list |
| 8 — Integration and submit | 🔄 T8.1 ✅ simulate MP3 · T8.2 ✅ visualizer live · T8.3–T8.5 (commit, DEVPOST, tag) pending owner sign-off |

**Known limits:** no resampling (non-48 kHz hosts are streamed as-is with a warning), the Q802USB has no digital control surface (so no knob events), and ACE-Step speed on CPU is limited by the hardware.

---

*Generated: DJlog — ReAnimate FM · Kiroween 2026 · Apache 2.0*
