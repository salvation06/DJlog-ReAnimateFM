# ReAnimate FM — Design

## Module Map

```
DJlog-ReAnimateFM/
├── clap-plugin/              Rust — CLAP plugin for transit DAW
│   └── src/
│       ├── lib.rs            Plugin entry point, wire protocol constants
│       ├── audio_source.rs   AudioSource trait (mockable interface)
│       ├── ring_buffer.rs    Lock-free SPSC ring buffer (ASIO safety)
│       ├── xenyx_source.rs   ASIO callback → ring buffer → pipe writer thread
│       ├── mock_source.rs    440 Hz sine tone (simulate mode)
│       ├── pipe_writer.rs    8-byte framing protocol writer
│       └── control_events.rs ControlEvent types (serde_json)
│
├── mcp-server/               Node.js / TypeScript — MCP server
│   └── src/
│       ├── types/
│       │   ├── audio.ts      PcmFrame, ControlEvent, MixerState, AnalogSignalFrame
│       │   ├── prompt.ts     SongGenerationPrompt + Zod schema
│       │   └── artifact.ts   AudioTrackArtifact, JobStatus
│       ├── config.ts         Environment config (mode, URLs, paths)
│       ├── features/
│       │   ├── PipeReader.ts         Interface
│       │   ├── RealPipeReader.ts     Named pipe, 8-byte frame parser, resync
│       │   ├── MockPipeReader.ts     Synthetic sine tone frames
│       │   ├── FrameBuffer.ts        4s sliding window
│       │   ├── FeatureExtractor.ts   Interface
│       │   ├── RealFeatureExtractor.ts RMS/BPM/pitch/band energy
│       │   ├── MockFeatureExtractor.ts Deterministic frame
│       │   └── PromptBuilder.ts      AnalogSignalFrame → SongGenerationPrompt
│       ├── adapters/
│       │   ├── SongGenerationAdapter.ts   Interface
│       │   ├── AceStepAdapter.ts          ACE-Step 1.5 REST + process manager
│       │   └── MockSongGenerationAdapter.ts <100ms mock
│       ├── output/
│       │   ├── Mp3Encoder.ts         Interface
│       │   ├── FfmpegMp3Encoder.ts   fluent-ffmpeg 320kbps
│       │   ├── ArtifactStore.ts      In-memory + filesystem
│       │   └── JobRunner.ts          Tier 2→3 orchestrator
│       ├── process/
│       │   ├── PipelineManager.ts    Read loop + control dispatch
│       │   └── ServiceFactory.ts     Wires real vs mock by config
│       ├── handlers/                 MCP tool handlers (start/stop/status/list/download)
│       ├── server.ts                 McpServer setup + tool registration
│       └── index.ts                  Entry point
│
└── visualizer/               Rust — egui + wgpu real-time visualizer
    └── src/
        ├── main.rs           eframe bootstrap (960×640, wgpu renderer)
        ├── audio/mod.rs      VisualizerFrame, VisualizerState, ArtifactSummary
        ├── ipc/mod.rs        HTTP poller (100ms, localhost:3722)
        └── ui/mod.rs         Full dashboard: VU meter, waveform, EQ bars, job panel
```

---

## Sequence Diagram — Happy Path

```
transit DAW     CLAP Plugin        Named Pipe       MCP Server         ACE-Step 1.5
     │               │                  │                │                   │
     │─ASIO cb──────▶│                  │                │                   │
     │               │─ring_buf.push()  │                │                   │
     │               │                  │                │                   │
     │         [pipe writer thread]      │                │                   │
     │               │─write_framed()──▶│                │                   │
     │               │                  │◀─readFrame()───│                   │
     │               │                  │──PcmFrame──────▶│                  │
     │               │                  │   FrameBuffer.append()             │
     │               │                  │   [4s window full]                 │
     │               │                  │   RealFeatureExtractor.extract()   │
     │               │                  │   → AnalogSignalFrame              │
     │               │                  │   PromptBuilder.build()            │
     │               │                  │   → SongGenerationPrompt          │
     │               │                  │                │──POST /generate──▶│
     │               │                  │                │◀─{ job_id }───────│
     │               │                  │   status: queued → generating      │
     │               │                  │                │──poll /status─────▶│
     │               │                  │                │◀─{ completed }─────│
     │               │                  │   FfmpegMp3Encoder.encode()        │
     │               │                  │   ArtifactStore.update(ready)      │
MCP Client◀──────────────────────── reanimatefm_status ──│                   │
Rust Visualizer◀─────────────────── GET /visualizer/latest                   │
```

---

## Wire Protocol (Named Pipe)

```
Offset  Size    Value
──────  ──────  ──────────────────────────────────────────────
0       4 bytes  Magic: 0x52454E4D ("RENM")
4       1 byte   Type:  0x00 = PCM frame | 0x01 = Control JSON
5       3 bytes  Length: payload size in bytes (big-endian uint24)
8       N bytes  Payload
```

**PCM Payload (type 0x00):**
```
0       8 bytes  timestamp_ns (big-endian u64)
8       8 bytes  sequence     (big-endian u64)
16      2048 B   samples      (1024 × i16 big-endian, stereo interleaved)
```

**Control Payload (type 0x01):** UTF-8 JSON `ControlEvent` object.

---

## Interface Contracts

### PipeReader
```typescript
interface PipeReader {
  connect(): Promise<void>;
  readFrame(): Promise<PcmFrame | ControlEvent | null>;
  disconnect(): Promise<void>;
  readonly isConnected: boolean;
}
```

### FeatureExtractor
```typescript
interface FeatureExtractor {
  extract(frames: PcmFrame[], mixerState: MixerState): AnalogSignalFrame;
}
```

### SongGenerationAdapter
```typescript
interface SongGenerationAdapter {
  connect(): Promise<void>;
  generate(prompt: SongGenerationPrompt): Promise<string>;
  pollStatus(jobId: string): Promise<JobStatus>;
  downloadResult(jobId: string): Promise<Buffer>;
  disconnect(): Promise<void>;
}
```

### Mp3Encoder
```typescript
interface Mp3Encoder {
  encode(inputWavBuffer: Buffer, outputPath: string): Promise<void>;
}
```

---

## PBT Invariants

### PBT-1 — Analog Bounds (`FeatureExtractor.pbt.test.ts`, 100 runs)
For any `PcmFrame[]` (including silence, clipping ±32767, DC offset):
- `rmsDb` ∈ [-96, 0], finite
- `bandEnergyLow/Mid/High` ∈ [0, 1], finite
- `bpmEstimate` ∈ [0, 200], finite
- `dominantPitchHz` ≥ 0, finite

### PBT-2 — Prompt Determinism (`PromptBuilder.pbt.test.ts`, 200 runs)
For any valid `AnalogSignalFrame`:
- `SongGenerationPromptSchema.safeParse(result).success === true`
- `textPrompt.length > 0`

---

## Visualizer HTTP Endpoints (added to MCP server)

```
GET /visualizer/latest
→ VisualizerFrame { timestampMs, rmsDb, bandEnergyLow, bandEnergyMid,
                    bandEnergyHigh, bpmEstimate, jobStatus, waveform[] }

GET /visualizer/artifacts
→ ArtifactSummary[] { jobId, status, mp3Path, createdAt, durationSeconds }
```

---

## MCP Tool Schemas

| Tool | Input | Output |
|---|---|---|
| `reanimatefm_start` | `{}` | `AudioTrackArtifact` (status: queued) |
| `reanimatefm_stop` | `{}` | `{ stopped: boolean }` |
| `reanimatefm_status` | `{ jobId: string }` | `AudioTrackArtifact` |
| `reanimatefm_list` | `{ limit?: number }` | `{ artifacts: AudioTrackArtifact[] }` |
| `reanimatefm_download` | `{ jobId: string }` | `{ jobId, mp3Base64, filename, sizeBytes }` |
