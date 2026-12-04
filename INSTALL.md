# ReAnimate FM — Install & Run Guide

## Prerequisites

| Tool | Version | Install |
|---|---|---|
| Node.js | 20+ (tested on 24) | https://nodejs.org |
| Rust + Cargo | 1.75+ | https://rustup.rs |
| uv (only for ACE-Step) | any | `winget install astral-sh.uv` |
| ffmpeg | bundled via `ffmpeg-static` | or set `FFMPEG_PATH` |

## 1. Build

```powershell
git clone --recursive https://github.com/salvation06/DJlog-ReAnimateFM.git   # --recursive pulls ACE-Step 1.5 (submodule)
cd DJlog-ReAnimateFM

# MCP server
cd mcp-server
npm install --legacy-peer-deps
npm approve-scripts ffmpeg-static     # npm 11.17+ blocks install scripts by default (skip on older npm)
npm rebuild ffmpeg-static
npm run build
npm test                              # 17 tests, ~2 min
cd ..

# Capture plugin + standalone feed
cd clap-plugin
cargo build --release                 # → target\release\reanimate_capture.dll, reanimate-feed.exe
cargo test                            # 13 tests
cd ..

# Visualizer
cd visualizer
cargo build --release                 # → target\release\reanimatefm-visualizer.exe
cd ..
```

If `ffmpeg-static` can't download (offline, or a blocked script), install ffmpeg (`winget install ffmpeg`) and set `$env:FFMPEG_PATH` to `ffmpeg.exe`.

## 2. Demo in simulate mode (no hardware, no GPU)

```powershell
# Terminal 1 — standalone server (visualizer feed + controls on 127.0.0.1:3722)
cd mcp-server; npm run demo

# Terminal 2 — dashboard
.\visualizer\target\release\reanimatefm-visualizer.exe
```

The header shows **● LIVE · SIMULATE**, with the VU meter, waveform, EQ bars and **BPM 120 · PITCH 440 Hz** moving. Click **⏺ Generate**:
- **🎙 CAPTURING** with a progress bar (4 s)
- **⚡ GENERATING**
- **✅ READY**, after about 10 s in total

A track card appears with **▶ Play**. The file is `output/artifacts/{jobId}.mp3` (30 s, 320 kbps) with a `{jobId}.json` sidecar that records the features, prompt and engine.

> The simulate generator is a **procedural synthesizer, not AI** (engine `simulate-synth`). Its tempo, key and mix follow the features extracted from the captured audio.

### From Kiro IDE (MCP)

`.kiro/settings/mcp.json` already registers the server (`node ./mcp-server/dist/index.js`, simulate mode). Tools:

```
reanimatefm_start      → { jobId, status: "capturing" }
reanimatefm_status     → poll (jobId optional: defaults to the latest job)
reanimatefm_list       → all jobs/artifacts, newest first
reanimatefm_download   → MP3 as base64
reanimatefm_stop       → cancel the in-flight job
reanimatefm_live       → current level / BPM / pitch / bands
```

The MCP server also serves the visualizer feed. Only one process can own port 3722; a second instance logs that the feed is disabled and keeps working over MCP.

## 3. Real mode: live audio from the Xenyx Q802USB

Connect the mixer over USB. Windows lists it as **"USB Audio CODEC"**.

**Terminal 1: server in real mode** (it creates the pipe `\\.\pipe\reanimatefm` and waits):
```powershell
cd mcp-server
$env:REANIMATEFM_GENERATOR = "mock"         # or leave unset to use ACE-Step (section 4)
npm run demo:real                           # or `npm start` for MCP/Kiro
```

**Terminal 2: the capture client.** Pick one:

```powershell
# A) No DAW: capture the mixer directly (WASAPI)
.\clap-plugin\target\release\reanimate-feed.exe --list-devices
.\clap-plugin\target\release\reanimate-feed.exe --device "USB Audio CODEC"

# B) Test without hardware: synthetic signal or a WAV file through the real pipe
.\clap-plugin\target\release\reanimate-feed.exe --mock
.\clap-plugin\target\release\reanimate-feed.exe --wav C:\path\to\loop.wav
```

```text
# C) In a CLAP host (transit, Bitwig, REAPER, ...)
copy clap-plugin\target\release\reanimate_capture.dll  "C:\Program Files\Common Files\CLAP\reanimate_capture.clap"
→ rescan plugins → insert "ReAnimate Capture" on the track whose input is the Q802USB.
  The plugin passes audio through and streams it to the pipe while the track is active.
```

Run `reanimate-feed` from **PowerShell or cmd**. Git Bash rewrites `\\.\pipe\…` arguments.

**Terminal 3:** the visualizer. The header turns **● LIVE · REAL** when audio arrives. Play into the mixer and click **⏺ Generate**.

Notes:
- **48 kHz expected.** The host or device should run at 48 kHz; other rates are streamed as-is (no resampling) with a warning.
- **No knob data.** The Q802USB is an analog mixer. Its knobs, EQ, phantom power and compressor are *heard* in the audio, but they aren't reported over USB.

## 4. ACE-Step 1.5 (real AI generation)

```powershell
cd acestep; uv sync; cd ..            # one-time: PyTorch + deps
$env:ACESTEP_URL = "http://127.0.0.1:8011"   # pick a free port (8001 is ACE-Step's default)
cd mcp-server; npm run demo:real      # REANIMATEFM_GENERATOR unset → ACE-Step
```

The adapter checks `GET /health` for `"service": "ACE-Step API"`. If nothing is running, it starts `uv run acestep-api --host 127.0.0.1 --port 8011` in `acestep/` (LLM disabled), waits up to 15 min for the first model load, then:
- submits `POST /release_task` with the prompt and the 4 s capture as `ref_audio`
- polls `POST /query_result`
- downloads from `/v1/audio`

If something other than ACE-Step answers on the port, the job fails with a message saying so.

### ACE-Step status

**Works on CPU, without patching any ACE-Step source.** Measured 2026-12-03 on the dev laptop (i7-1065G7, 32 GB RAM, Intel Iris, no CUDA):

| Item | Value |
|---|---|
| Model weights (first run) | 9.4 GB into `acestep/checkpoints/` (~32 min at 4.5 MB/s). The 5 Hz LM weights must be present even with the LM disabled |
| Server start (models loaded eagerly) | ~2 min 40 s |
| Server RAM | ~12.6 GB working set |
| **Full pipeline: real mode, `reanimate-feed` → pipe → features → ACE-Step → MP3**, 10 s track, 4 steps, 4 s reference clip | **188 s**, verified end to end (engine `ace-step`, 120 BPM / 220 Hz extracted) |
| ACE-Step alone, 10 s, 4 steps | ~80 s |
| ACE-Step alone, 30 s, 8 steps | ~5 min 50 s (DiT 146 s + VAE decode 169 s) |

Start ACE-Step yourself, or let the adapter spawn it:

```powershell
cd acestep
$env:ACESTEP_DEVICE='cpu'; $env:ACESTEP_INIT_LLM='false'; $env:ACESTEP_NO_INIT='false'
uv run --no-sync acestep-api --host 127.0.0.1 --port 8011
```

Settings for a live demo on CPU: `ACESTEP_STEPS=4` (and `CAPTURE_SECONDS=8` for faster turnaround). Close heavy apps first (RAM). On a CUDA GPU, use the defaults (30 s, 8 steps).

## 5. Overlay: your loop + an AI layer

Every job **keeps the captured audio** and adds the AI part on top. It doesn't replace your audio.

1. **Capture:** records `CAPTURE_SECONDS` (default 16) plus 2 s of margin. Keep the loop playing.
2. **Loop:** cuts the capture to whole bars at the detected BPM, with an even number of bars near the requested length (for example 8 bars = 16 s at 120 BPM). The loop point is fine-tuned on the beat envelope, so the loop repeats without a flam even when the BPM estimate is slightly off.
3. **AI layer:** in `cover` mode (default), ACE-Step gets the loop as `src_audio` and renders it in the `LAYER_PROMPT` style (default: a hard-hitting drum beat). The output keeps your loop's timing. In `text2music` mode, it writes a new part at the loop's BPM.
4. **Align:** the layer is phase-locked to your loop's beat by onset cross-correlation (±½ beat), then level-matched.
5. **Arrange:** an intro of your loop alone (`INTRO_LOOPS`), then loop + AI layer repeated to `SONG_SECONDS` (default 60), with a 2 s fade-out, normalized to -1 dBFS. Output: `{jobId}.mp3`.
6. **Stems for your DAW:** `{jobId}.original.wav` (the loop) and `{jobId}.layer.wav` (the aligned AI layer). Both are the same length and line up sample-for-sample.

Measured on CPU, 4 steps: an 8 s cover layer takes about 1 minute. A 16 s layer takes about 2–3 minutes.

> True stem generation ("generate the DRUMS track for this audio", ACE-Step `lego`) needs the ACE-Step **base** model, which isn't downloaded here. The turbo model supports `text2music`, `cover` and `repaint` only.

## Environment variables

See [PROJECT_SPEC.md §12](PROJECT_SPEC.md#12-environment-variables) for the full list. The most used:

| Variable | Default | Purpose |
|---|---|---|
| `REANIMATEFM_MODE` | `real` | `simulate` or `real` |
| `REANIMATEFM_GENERATOR` | `mock` (simulate) / `acestep` (real) | Generator override |
| `ACESTEP_URL` | `http://127.0.0.1:8001` | ACE-Step URL (port passed to the spawned server) |
| `ACESTEP_STEPS` | `8` | Diffusion steps (fewer = faster on CPU) |
| `CAPTURE_SECONDS` | `16` | Loop length to capture (4–60; cut to whole bars) |
| `SONG_SECONDS` | `60` | Length of the arranged song |
| `LAYER_MODE` | `cover` | `cover` (time-aligned from your loop) or `text2music` |
| `LAYER_PROMPT` | `hard-hitting drum beat, …` | What the AI layer should be |
| `ACESTEP_COVER_STRENGTH` | `0.6` | 0–1: how closely a cover layer follows your loop |
| `MIX_ORIGINAL_GAIN` / `MIX_LAYER_GAIN` | `1.0` / `0.8` | Mix levels |
| `LOOP_BPM` | `0` (detect) | Source tempo, e.g. the Electribe's BPM. Set it for sustained or chopped material where detection reads 0 |
| `INTRO_LOOPS` | `1` | Loops of original-only intro before the AI layer comes in |
| `VIZ_PORT` | `3722` | Visualizer feed |
| `FFMPEG_PATH` | bundled | ffmpeg override |

## Troubleshooting

| Symptom | Fix |
|---|---|
| Dashboard says **SERVER OFFLINE** | Start `npm run demo` (or the MCP server). Check that nothing else holds port 3722. |
| **NO AUDIO · REAL** | No capture client is connected. Start `reanimate-feed` or activate the plugin track. Jobs fail after 30 s with that hint. |
| `Port … is in use by a service that is not ACE-Step` | Set `ACESTEP_URL` to a free port. |
| `MP3 encode failed: Cannot find ffmpeg` | Run `npm approve-scripts ffmpeg-static && npm rebuild ffmpeg-static`, or set `FFMPEG_PATH`. |
| `listen EACCES` on a port | Windows/Hyper-V reserves dynamic port ranges. Pick another `VIZ_PORT`. |
| A second `reanimatefm_start` is refused | Only one job runs at a time. Poll `reanimatefm_status`, or use `reanimatefm_stop`. |
