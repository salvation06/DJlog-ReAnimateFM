# ReAnimate FM — Devpost Submission Notes

**Contest:** Kiroween 2026 — Resurrection Category
**Deadline:** December 4, 2026 — 2:00 PM PT
**Repo:** https://github.com/salvation06/DJlog-ReAnimateFM (update with actual URL)

---

## What We Built

**DJlog — ReAnimate FM** resurrects the analog mixing experience by bridging a physical Behringer Xenyx Q802USB mixer to a local AI music generation engine through a custom MCP (Model Context Protocol) streaming server.

Plug in your mixer, hit start in Kiro IDE, and ReAnimate FM captures your live analog signal, extracts musical features (BPM, pitch, EQ balance), feeds them to ACE-Step 1.5 running locally, and delivers a generated MP3 — no cloud, no API fees, no latency tax.

---

## How Kiro Was Used

### Specs (`.kiro/specs/analog-ai-synth/`)
Used the Spec workflow to generate `requirements.md`, `design.md`, and `tasks.md` before writing a single line of code. This forced every interface to be defined before its implementation, eliminating cross-layer leakage.

### Steering (`.kiro/steering/`)
`architecture.md` enforces the three-tier boundary (Hardware → Signal Processing → AI Adapter) across every agent and every surface. `resurrection-rules.md` locks down mockability requirements so the full pipeline runs without hardware on day one.

### Custom Agents (`.kiro/agents/`)
- `hardware-bridge-architect` — scoped to the Rust CLAP plugin and named pipe, enforces ASIO real-time safety
- `ai-music-integrator` — scoped to the ACE-Step adapter and MCP tool surface

### Hooks (`.kiro/hooks/`)
- `on-save-typecheck` — runs `tsc --noEmit` on every TypeScript save and verifies mock parity
- `on-spec-task-complete` — appends to this file automatically as tasks complete

### MCP (`.kiro/settings/mcp.json`)
Configured the ReAnimate FM server itself as an MCP server consumable by Kiro IDE, plus a filesystem MCP server exposing hardware docs and output artifacts to agents.

### DivaSwarm Integration
Loaded DivaSwarm v7.4.0 from `github.com/salvation06/DivaSwarm`. Ran the full dialectical evaluation:
- **Architect** traced the signal chain and identified the ASIO real-time violation
- **Skeptic** surfaced four concrete failure points (pipe syscall in ASIO callback, ACE-Step process lifecycle, MusicGen license contamination, missing pipe framing protocol)
- **Believer** provided working mitigations for all four
- **Diva** scored 7.5/10 and prescribed the exact fixes applied in this build

---

## Technical Stack

| Component | Technology | License |
|---|---|---|
| DAW / Host | transit (Rust, ASIO) | Apache 2.0 |
| CLAP Plugin | Rust + heapless SPSC ring buffer | Apache 2.0 |
| Pipe transport | Windows named pipe + 8-byte framing protocol | — |
| MCP Server | Node.js / TypeScript + @modelcontextprotocol/sdk | Apache 2.0 |
| AI Engine | ACE-Step 1.5 (local, no cost) | MIT |
| MP3 Encoding | ffmpeg via fluent-ffmpeg | LGPL (runtime) |
| Visualizer | Rust + egui + wgpu | Apache 2.0 |
| PBT | fast-check | Apache 2.0 |
| Streaming/DJ | Liquidsoap / Mixxx (optional integration) | GPL-2.0 |

---

## Progress Log

<!-- Appended automatically by on-spec-task-complete hook -->
