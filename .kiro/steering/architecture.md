# ReAnimate FM — Architecture Steering

## Project Identity

**DJlog — ReAnimate FM** is a custom MCP streaming server that interfaces a Behringer Xenyx Q802USB analog mixer with Stability AI Stable Audio 3.0, producing AI-generated MP3 tracks driven by live analog input. It is the primary Kiroween 2026 submission.

## Three-Tier Boundary — STRICTLY ENFORCED

Kiro must never mix concerns across these three layers. Each layer communicates with adjacent layers only through the defined contracts below.

---

### Tier 1 — Hardware Ingestion Layer
**Location:** `clap-plugin/` (Rust)

**Responsibility:** Capture raw analog audio and control state from the Behringer Xenyx Q802USB via transit DAW's CLAP plugin API.

**Outputs (to Tier 2 only, via named pipe `\\.\pipe\reanimatefm`):**
- Binary PCM frames: 16-bit signed integer, 48kHz, stereo, 512-sample chunks
- JSON control events: `ControlEvent` structs (PascalCase `kind`, `timestampMs`). Note: the Q802USB is analog and does not report knob/EQ state over USB, so these come only from future hardware or manual input

**Constraints:**
- No audio processing, feature extraction, or business logic in this tier
- No direct HTTP calls
- Must operate in ASIO callback context — zero heap allocation in the hot path
- Fallback: `reanimate-feed --mock` streams a synthetic 120 BPM test signal through the same pipe; the MCP server's simulate mode bypasses the pipe entirely
- Pipe roles: the Node MCP server is the named-pipe SERVER (creates and listens); the plugin / feed is the CLIENT and reconnects every 500 ms

**Key types (Rust):**
```rust
pub struct PcmFrame {
    pub samples: [i16; 1024], // stereo interleaved, 512 frames
    pub timestamp_ns: u64,
    pub sequence: u64,
}

pub struct ControlEvent {
    pub timestamp_ns: u64,
    pub kind: ControlKind, // GainChange | EqChange | PhantomPower | Compressor
    pub channel: u8,
    pub value: f32, // normalized 0.0–1.0
}
```

---

### Tier 2 — Signal-to-Prompt Translation Layer
**Location:** `mcp-server/src/features/` and `mcp-server/src/handlers/` (Node.js / TypeScript)

**Responsibility:** Read from the named pipe, extract musically meaningful features from raw PCM, translate them into a structured `SongGenerationPrompt`.

**Inputs:** Raw pipe bytes from Tier 1
**Outputs (to Tier 3 only):** `SongGenerationPrompt` JSON objects

**Feature extraction targets:**
- RMS level (overall loudness)
- BPM estimation (onset detection over sliding 4-second window)
- Dominant pitch / key estimate (autocorrelation)
- 3-band energy (80Hz, 2.5kHz, 12kHz — matching Xenyx EQ bands)
- Mixer state: gain, EQ knob positions, compressor active

**Key types (TypeScript):**
```typescript
interface AnalogSignalFrame {
  timestampMs: number;
  sequenceId: number;
  rmsDb: number;           // -96.0 to 0.0
  bpmEstimate: number;     // 60–200, or 0 if undetected
  dominantPitchHz: number; // 0 if silent
  bandEnergyLow: number;   // 0.0–1.0 (normalized, 80Hz band)
  bandEnergyMid: number;   // 0.0–1.0 (2.5kHz band)
  bandEnergyHigh: number;  // 0.0–1.0 (12kHz band)
  mixerState: MixerState;
}

interface MixerState {
  gainChannel1: number;    // 0.0–1.0
  gainChannel2: number;    // 0.0–1.0
  eqLow: number;           // 0.0–1.0
  eqMid: number;           // 0.0–1.0
  eqHigh: number;          // 0.0–1.0
  compressorActive: boolean;
  phantomPower: boolean;
}

interface SongGenerationPrompt {
  id: string;              // uuid v4
  createdAt: string;       // ISO 8601
  textPrompt: string;      // assembled from feature analysis
  audioClipBase64: string; // 4-second PCM clip, base64 WAV, for audio-to-audio
  durationSeconds: number; // requested output length
  styleHints: string[];    // e.g. ["uptempo", "heavy bass", "bright highs"]
  sourceFrame: AnalogSignalFrame;
}
```

**Constraints:**
- All values in `AnalogSignalFrame` must be finite numbers — no NaN, no Infinity (enforced by PBT)
- Band energy values must be in [0.0, 1.0] for any input including clipping and DC offset
- `SongGenerationPrompt.textPrompt` must be non-empty for any valid `AnalogSignalFrame`

---

### Tier 3 — AI Song Maker Adapter Layer
**Location:** `mcp-server/src/adapters/` and `mcp-server/src/output/` (Node.js / TypeScript)

**Responsibility:** Accept a `SongGenerationPrompt`, call the Stability AI Stable Audio 3.0 `audio-to-audio` REST endpoint, poll for completion, encode the result to MP3, and store the artifact.

**Inputs:** `SongGenerationPrompt` from Tier 2
**Outputs:** `AudioTrackArtifact`

**Key types (TypeScript):**
```typescript
type JobStatus = 'queued' | 'generating' | 'ready' | 'failed';

interface AudioTrackArtifact {
  jobId: string;
  status: JobStatus;
  promptId: string;
  mp3Path: string | null;    // local filesystem path once ready
  mp3SizeBytes: number | null;
  durationSeconds: number | null;
  createdAt: string;
  completedAt: string | null;
  stabilityGenerationId: string | null;
  error: string | null;
}
```

**Stability AI endpoint reference:**
- Base URL: `https://api.stability.ai/v2beta/audio/stable-audio-3`
- Method: `POST multipart/form-data`
- Fields: `prompt` (string), `audio` (WAV file), `output_format` (mp3), `duration` (number)
- Auth: `Authorization: Bearer $STABILITY_API_KEY`
- Response: `{ id: string, status: string }` — poll `GET /result/{id}`

**Constraints:**
- API key read from `STABILITY_API_KEY` environment variable only — never hardcoded
- Adapter must be swappable: implement `SongGenerationAdapter` interface so the mock can replace it
- MP3 encoding via `fluent-ffmpeg` wrapping the ffmpeg binary
- Artifacts stored under `output/artifacts/` with filename `{jobId}.mp3`

---

## MCP Server Contract

The Node.js server exposes these MCP tools:

| Tool name | Description |
|---|---|
| `reanimatefm_start` | Begin capturing from the named pipe and start the job pipeline |
| `reanimatefm_stop` | Halt capture, finish any in-flight generation |
| `reanimatefm_status` | Return current `AudioTrackArtifact` for active job |
| `reanimatefm_list` | List all completed artifacts |
| `reanimatefm_download` | Return base64 MP3 for a given jobId |

Transport: **stdio** for MCP (Kiro IDE). The visualizer uses a separate local HTTP feed on `127.0.0.1:3722` (`/visualizer/latest`, `/visualizer/artifacts`, `POST /control/start|stop`). All server logging goes to stderr; stdout is reserved for JSON-RPC.

---

## Technology Choices — Rationale

| Component | Choice | Reason |
|---|---|---|
| DAW | transit (Rust, Apache 2.0), or any CLAP host | Open-source Rust host with ASIO + CLAP; REAPER and Bitwig also work. `reanimate-feed.exe` (WASAPI via cpal) removes the DAW dependency entirely |
| Plugin format | CLAP | Rust-native via `clap-sys` crate, no C++ wrapper needed |
| Pipe transport | Windows named pipe | Zero-copy, synchronous, works across processes on same host |
| MCP server | Node.js / TypeScript | MCP SDK is TypeScript-first; `@modelcontextprotocol/sdk` |
| AI engine | Stability AI Stable Audio 3.0 | Real REST API, audio-to-audio endpoint, fully licensed data |
| MP3 encoding | ffmpeg via fluent-ffmpeg | Standard, battle-tested, handles WAV→MP3 reliably |
| PBT | fast-check | TypeScript-native property-based testing |
