# DJlog — ReAnimate FM

> **Kiroween 2026 — Resurrection Category**

ReAnimate FM is a custom MCP (Model Context Protocol) streaming server that bridges a **Behringer Xenyx Q802USB analog mixer** to **Stability AI's Stable Audio 3.0** API, producing AI-generated MP3 tracks driven by live analog input.

## What It Does

1. **Capture** — The [transit DAW](https://github.com/transit-audio/transit) (Rust, ASIO) hosts a custom CLAP plugin (`reanimate-capture`) that reads PCM frames and MIDI events from the Xenyx Q802USB over its USB audio interface.
2. **Bridge** — The plugin writes binary audio frames and JSON control events to a Windows named pipe (`\\.\pipe\reanimatefm`).
3. **Process** — The **ReAnimate FM MCP Server** (Node.js / TypeScript) reads the pipe, extracts audio features (BPM, RMS, pitch, 3-band EQ state, gain/knob positions), and translates them into a `SongGenerationPrompt`.
4. **Generate** — The server calls the [Stability AI Stable Audio 3.0](https://platform.stability.ai/) `audio-to-audio` endpoint, sending both the audio clip and the structured prompt.
5. **Output** — The finished generation is encoded to **MP3** and saved locally. The MCP server streams job status and the final artifact URL as MCP tool results, consumable by Kiro IDE or any MCP-compatible client.

## Architecture

```
Behringer Xenyx Q802USB
        │  ASIO / USB Audio Class 2
        ▼
   transit DAW (Rust)
        │  reanimate-capture CLAP plugin
        ▼
   Named Pipe  \\.\pipe\reanimatefm
        │  PCM frames + JSON control events
        ▼
┌─────────────────────────────────────┐
│     ReAnimate FM MCP Server         │
│     mcp-server/  (Node.js/TS)       │
│                                     │
│  PipeReader → FeatureExtractor      │
│  → PromptBuilder → StabilityAdapter │
│  → Mp3Encoder → ArtifactStore       │
│  → MCP SSE transport                │
└─────────────────────────────────────┘
        │  MCP stdio / SSE
        ▼
  Kiro IDE · UI Dashboard · any client
```

## Repository Structure

```
DJlog-ReAnimateFM/
├── .kiro/
│   ├── steering/          # Kiro architectural constraints
│   ├── specs/             # Requirements, design, tasks
│   ├── agents/            # Custom Kiro agents
│   ├── hooks/             # Automation hooks
│   └── settings/          # MCP server config
├── mcp-server/            # Node.js MCP server (TypeScript)
│   └── src/
│       ├── handlers/      # MCP tool/resource handlers
│       ├── features/      # Audio feature extraction
│       ├── adapters/      # Stability AI adapter
│       ├── output/        # MP3 encoder / artifact store
│       └── mock/          # Deterministic mock providers
├── clap-plugin/           # Rust CLAP plugin for transit DAW
├── ui/                    # React/TS control dashboard
└── docs/                  # Hardware specs, API references
```

## Kiro Features Used

| Feature | Usage |
|---|---|
| **Specs** | Three-artifact spec workflow drives all stubs |
| **Steering** | `architecture.md` and `resurrection-rules.md` enforce layer boundaries |
| **Custom Agents** | `hardware-bridge-architect` and `ai-music-integrator` |
| **Hooks** | Type-check on save, DEVPOST_NOTES update on spec task complete |
| **MCP** | Filesystem docs MCP + OpenAPI fetch MCP for Stability AI |

## Hardware

- **Mixer:** Behringer Xenyx Q802USB
  - 2-in / 2-out USB audio interface
  - 16-bit / 48kHz
  - 3-band EQ (80Hz low, 2.5kHz mid, 12kHz high)
  - Phantom power, compressor, main/phones outputs
- **DAW:** [transit](https://github.com/transit-audio/transit) — Rust, native ASIO, VST3/CLAP, Apache 2.0

## Submission

- **Contest:** Kiroween 2026 — Resurrection Category
- **Deadline:** December 4, 2026 — 2:00 PM PT
- **License:** Apache 2.0
