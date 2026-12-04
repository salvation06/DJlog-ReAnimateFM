# ReAnimate FM — Devpost Submission Notes

**Contest:** Kiroween 2026 — Resurrection Category
**Deadline:** December 4, 2026 — 2:00 PM PT
**Repo:** https://github.com/salvation06/DJlog-ReAnimateFM (confirm the URL before submitting)

---

## What We Built

**DJlog — ReAnimate FM** resurrects the analog mixing experience by bridging a physical Behringer Xenyx Q802USB mixer to a local AI music generation engine through a custom MCP (Model Context Protocol) streaming server.

Plug in your mixer, hit start in Kiro IDE (or **⏺ Generate** in the live dashboard), and ReAnimate FM:
1. captures 4 seconds of your live analog signal
2. extracts musical features (tempo by onset autocorrelation, pitch by YIN, 3-band FFT energy, level)
3. turns them into a prompt plus a reference clip for ACE-Step 1.5 running **locally**
4. delivers a 30 s MP3

No cloud and no API fees.

**Two ways in:**
- a real **CLAP plugin** (`reanimate-capture.clap`) for any CLAP host
- `reanimate-feed.exe`, which captures the mixer's USB codec directly over WASAPI, with no DAW needed

**Demo without hardware:** simulate mode feeds a synthetic 120 BPM signal through the *same* real feature extractor. A procedural synthesizer then renders the track. It is labeled `simulate-synth` everywhere and does not claim to be AI.

---

## How Kiro Was Used

### Specs (`.kiro/specs/analog-ai-synth/`)
Used the Spec workflow to generate `requirements.md`, `design.md`, and `tasks.md` before writing a single line of code. This forced every interface to be defined before its implementation, eliminating cross-layer leakage.

### Steering (`.kiro/steering/`)
`architecture.md` enforces the three-tier boundary (Hardware → Signal Processing → AI Adapter) across every agent and every surface. `resurrection-rules.md` locks down mockability requirements so the full pipeline runs without hardware on day one.

### Custom Agents (`.kiro/agents/`)
- `hardware-bridge-architect` — scoped to the Rust CLAP plugin and named pipe, enforces audio-thread real-time safety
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

**Second pass (Dec 3): audit, then rebuild.** A **code reviewer**, **QA tester** and **skeptic** ran against the scaffold in parallel. They found that the parts never actually met:
- the DLL exported no `clap_entry`
- both ends of the named pipe were clients
- the ACE-Step adapter called endpoints that don't exist
- `console.log` corrupted the MCP stdio stream
- the visualizer port had no server
- silence was read as 200 BPM

Every finding was fixed and re-verified by running it:
- **Tests:** 17 jest (property-based, DSP, pipe, end to end) and 13 cargo (including a C-ABI host driving the plugin)
- **MCP:** a raw stdio client confirmed 0 non-JSON stdout lines
- **Real pipe:** a run through the named pipe produced a 30 s MP3 in 8 s

The orchestrator would not accept "it works" from any agent without command output. That rule caught every one of these bugs.

---

## Technical Stack

| Component | Technology | License |
|---|---|---|
| Host | any CLAP host (transit, Bitwig, REAPER), or `reanimate-feed` (cpal / WASAPI) | — |
| CLAP Plugin | Rust + clap-sys, lock-free SPSC ring buffer | Apache 2.0 |
| Pipe transport | Windows named pipe + 8-byte framing protocol | — |
| MCP Server | Node.js / TypeScript + @modelcontextprotocol/sdk | Apache 2.0 |
| AI Engine | ACE-Step 1.5 (local, no cost) | MIT |
| MP3 Encoding | ffmpeg (`ffmpeg-static` binary, run as a separate process) via fluent-ffmpeg | GPL build of the binary; not linked |
| Visualizer | Rust + egui + wgpu | Apache 2.0 |
| PBT | fast-check | Apache 2.0 |

---

## Progress Log

<!-- Appended automatically by on-spec-task-complete hook -->
