# ReAnimate FM — Install & Run Guide

## Prerequisites

| Tool | Minimum Version | Install |
|---|---|---|
| Node.js | 20+ | https://nodejs.org |
| Rust + Cargo | 1.75+ | https://rustup.rs |
| Python | 3.11–3.12 | https://python.org |
| uv | any | `winget install astral-sh.uv` |
| git | any | https://git-scm.com |
| ffmpeg | any | `winget install ffmpeg` |

**GPU note:** ACE-Step 1.5 runs best with an NVIDIA GPU (4GB+ VRAM, CUDA 12.8).  
Without a CUDA GPU the model falls back to CPU — generation takes several minutes per track.  
**The simulate mode requires no GPU at all** and is the recommended demo path.

---

## 1. Clone the Repository

```powershell
git clone https://github.com/salvation06/DJlog-ReAnimateFM.git
cd DJlog-ReAnimateFM
```

---

## 2. Install ACE-Step 1.5

ACE-Step is included as a subproject. Its `uv sync` has already been run if you cloned this repo. If not:

```powershell
cd acestep
uv sync          # downloads PyTorch + all deps (~3-5 GB, one-time)
cd ..
```

---

## 3. Install MCP Server Dependencies

```powershell
cd mcp-server
npm install --legacy-peer-deps
cd ..
```

---

## 4. Build the Rust CLAP Plugin

```powershell
cd clap-plugin
cargo build --release
cd ..
```

The compiled plugin will be at:
```
clap-plugin\target\release\reanimate_capture.dll
```

Load this `.dll` as a CLAP plugin inside [transit DAW](https://github.com/transit-audio/transit).

---

## 5. Build the Rust Visualizer

```powershell
cd visualizer
cargo build --release
cd ..
```

The compiled visualizer will be at:
```
visualizer\target\release\reanimatefm-visualizer.exe
```

---

## Running — Simulate Mode (No Hardware / No GPU Required)

This is the fastest way to verify the full pipeline end-to-end.

**Terminal 1 — Start the MCP server in simulate mode:**
```powershell
cd mcp-server
$env:REANIMATEFM_MODE = "simulate"
node dist/index.js
# Or if not built yet: npx ts-node src/index.ts
```

**Terminal 2 — Start the visualizer:**
```powershell
.\visualizer\target\release\reanimatefm-visualizer.exe
```

The visualizer connects to `http://localhost:3722` automatically and renders the live dashboard.

**In Kiro IDE** — once the MCP server is running, use these tools:
```
reanimatefm/start    → begins pipeline, returns queued job
reanimatefm/status   → poll with the jobId
reanimatefm/list     → see all completed artifacts
reanimatefm/download → get the MP3 as base64
```

**Output:** `output/artifacts/{jobId}.mp3` — a generated MP3 from the mock audio.

---

## Running — Real Mode (Behringer Xenyx + ACE-Step)

### Step 1 — Start ACE-Step API Server

```powershell
cd acestep
.\start_api_server.bat
# Server starts at http://localhost:8001
# Models download automatically on first run (~2-10 GB)
```

Wait for the message: `Uvicorn running on http://127.0.0.1:8001`

### Step 2 — Load CLAP Plugin in transit DAW

1. Download and install [transit DAW](https://transit-audio.com)
2. Open transit → Settings → Plugin Paths → add `clap-plugin\target\release\`
3. Scan for plugins — `ReAnimate Capture` should appear
4. Create a new audio track, set input to your Behringer Xenyx Q802USB
5. Insert the `ReAnimate Capture` plugin on that track
6. The plugin automatically connects to `\\.\pipe\reanimatefm` and starts streaming

### Step 3 — Start the MCP Server in Real Mode

```powershell
cd mcp-server
$env:REANIMATEFM_MODE = "real"
$env:ACESTEP_URL = "http://localhost:8001"
node dist/index.js
```

### Step 4 — Start the Visualizer

```powershell
.\visualizer\target\release\reanimatefm-visualizer.exe
```

### Step 5 — Generate

In Kiro IDE:
```
reanimatefm/start
```

Play audio through your Xenyx mixer. The pipeline captures 4 seconds of audio,
extracts features, generates an AI track via ACE-Step, and saves `{jobId}.mp3`.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `REANIMATEFM_MODE` | `real` | Set to `simulate` to run without hardware or GPU |
| `ACESTEP_URL` | `http://localhost:8001` | ACE-Step API server URL |
| `ACESTEP_CMD` | `uv run acestep-api` | Command to start ACE-Step (auto-managed) |
| `REANIMATEFM_PIPE` | `\\.\pipe\reanimatefm` | Named pipe path (Windows only) |
| `OUTPUT_DIR` | `./output/artifacts` | Where MP3 files are saved |
| `MCP_PORT` | `3721` | MCP SSE port |
| `VIZ_PORT` | `3722` | Visualizer HTTP feed port |

---

## Kiro IDE MCP Configuration

The `.kiro/settings/mcp.json` is already configured. To register the server with Kiro IDE:

1. Open Kiro IDE in this workspace
2. The `reanimatefm` MCP server starts automatically in simulate mode
3. Use `reanimatefm/start` from any chat session or agent

---

## Build Verification Results

| Step | Status | Notes |
|---|---|---|
| `npm install` | ✅ PASS | 383 packages installed |
| `tsc --noEmit` | ✅ PASS | Zero type errors |
| `cargo build` (CLAP plugin) | ✅ PASS | 1 dead_code warning (harmless) |
| `cargo build` (visualizer) | ✅ PASS | 3 dead_code warnings (harmless) |
| `uv sync` (ACE-Step) | ✅ PASS | All dependencies resolved |
| ACE-Step GPU | ⚠️ CPU ONLY | No CUDA GPU on this machine — use simulate mode for demo |

---

## Troubleshooting

**`ECONNREFUSED localhost:8001`**  
ACE-Step is not running. Start it with `.\acestep\start_api_server.bat` first, or use simulate mode.

**`ENOENT \\.\pipe\reanimatefm`**  
The CLAP plugin is not loaded in transit DAW, or transit is not running. Use simulate mode.

**Visualizer shows OFFLINE**  
The MCP server HTTP feed on port 3722 is not up. Ensure `node dist/index.js` is running.

**`ffmpeg not found`**  
Install ffmpeg: `winget install ffmpeg` and restart your terminal.

**ACE-Step generation is very slow (CPU)**  
Expected without a CUDA GPU. A 30-second track takes ~5-10 minutes on CPU.  
For the hackathon demo, simulate mode produces an MP3 in under 2 seconds.

---

## Project Structure

```
DJlog-ReAnimateFM/
├── .kiro/              Kiro IDE config (steering, specs, agents, hooks, MCP)
├── acestep/            ACE-Step 1.5 (cloned, uv sync complete)
├── clap-plugin/        Rust CLAP plugin for transit DAW
├── mcp-server/         Node.js MCP server (TypeScript)
├── output/artifacts/   Generated MP3 files land here
├── visualizer/         Rust egui+wgpu real-time dashboard
├── DEVPOST_NOTES.md    Kiroween submission write-up
├── THE_PULSE.md        DivaSwarm project state tracker
└── INSTALL.md          This file
```
