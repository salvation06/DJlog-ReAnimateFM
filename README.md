<p align="center">
  <img src="docs/media/reanimate-fm-logo.png" alt="ReAnimate FM — Analog Soul · AI Voice" width="300">
</p>

# DJlog — ReAnimate FM

> **Kiroween 2026 — Resurrection Category** · Apache 2.0

## Old mixer. New musical life.

**ReAnimate FM gives a KORG Electribe EA-1 mkII and a Xenyx mixer new musical life. The KORG creates the sounds, the Xenyx shapes the mix, and ReAnimate FM generates an AI layer and blends it over the captured performance. Your original sound stays at the heart of the track.**

## From hardware groove to AI-layered track

![ReAnimate FM hardware flow: KORG Electribe EA-1 mkII creates the sound, audio enters the Xenyx Q802USB for mixing and EQ, USB audio reaches ReAnimate FM for capture and AI generation, and the original plus aligned AI layer become a mixed song and WAV stems](docs/media/reanimate-fm-hardware-flow.png)

**KORG makes the sound → Xenyx shapes the mix → ReAnimate adds the AI layer.**

1. **Create on the KORG Electribe EA-1 mkII.** Play and sequence the synth sounds that form the original performance.
2. **Mix through the Behringer Xenyx Q802USB.** Route the KORG's audio output into the mixer's line input, shape the tone and levels, and send the mix to the computer over USB.
3. **Build on it in ReAnimate FM.** Capture a bar-aligned loop, generate a new layer with local ACE-Step 1.5, then align and mix that layer over the original. Export a finished MP3 and separate original/AI WAV stems for further work in a DAW.

The resurrection is the whole rig: hands-on synth performance and analog mixing gain an AI-assisted next step. The connection carries **audio**; ReAnimate analyzes the resulting sound rather than reading the hardware's knobs. Generation happens after capture, with its progress shown in the app.

<details>
<summary>Meet the hardware in the demo rig</summary>

| The sound source | The analog mix |
|---|---|
| <img src="docs/media/korg-electribe-ea1-mkii.jpg" alt="Teal KORG Electribe EA-1 mkII analog-modeling synthesizer with knobs and 16-step sequencer" width="420"> | <img src="docs/media/xenyx-q802usb.jpg" alt="Behringer Xenyx Q802USB analog mixer with USB audio interface" width="220"> |
| **KORG Electribe EA-1 mkII** — analog-modeling synthesis and hands-on pattern performance. This is where the demo sounds originated. | **Behringer Xenyx Q802USB** — hardware mixing, EQ and USB audio capture. This is where the source performance was mixed. |

Catalog product photos: [KORG EA-1 mkII / zZounds](https://www.zzounds.com/item--KOREA1MK2) and [Xenyx Q802USB / zZounds](https://www.zzounds.com/item--BEHQ802USB). Product images and trademarks belong to their respective owners. The hero graphic is an AI-assisted illustration based on these hardware references and the actual ReAnimate FM dashboard.

</details>

### The problem

An older analog mixer can still sound great, but it cannot help you develop a musical idea. Turning a good jam into a layered track means recording, arranging, and finding the next part yourself. Meanwhile, generating an unrelated AI song can leave the performance that inspired it behind.

### The answer

**Keep the performance. Build on it.** ReAnimate FM captures your live audio, finds its tempo and musical features, and uses a local AI music model to generate a complementary layer. It aligns and mixes that layer with your original loop, giving you a song to play back plus separate stems to keep working with.

### What gets resurrected?

- **The hardware:** the KORG Electribe EA-1 mkII supplies the performance and the Xenyx Q802USB supplies the analog mix; ReAnimate connects both to local AI-assisted track creation.
- **The idea:** a fleeting riff or groove becomes the foundation of a layered track you can hear, save, and develop.
- **The musician's voice:** the original recording remains in the mix, alongside the generated layer.

**Plug in → play → capture → reanimate.** Hear the creator's favorite result below, then compare an original loop with its finished mix.

## Watch and listen

### ★ Featured track — Creator's pick

**The best recording to hear first.**

**[▶ PLAY THE FEATURED TRACK](https://salvation06.github.io/DJlog-ReAnimateFM/#featured)** · [Download MP3](docs/media/reanimate-fm-featured-track.mp3)

Then compare the original analog loop with its layered mix below.


![ReAnimate FM live visualizer: audio meters, waveform, EQ bands and animated vinyl](docs/media/reanimate-fm-live.gif)

Recorded from the running **ReAnimate FM — Live Visualizer** with live audio input. The GIF is silent; listen to the recordings below.

| Original analog loop | Finished mix: original + AI layer |
|---|---|
| [▶ Play original loop](https://salvation06.github.io/DJlog-ReAnimateFM/#original) | [▶ Play finished mix](https://salvation06.github.io/DJlog-ReAnimateFM/#mix) |
| [MP3](docs/media/reanimate-fm-original-loop.mp3) · [Original WAV](docs/media/reanimate-fm-original-loop.wav) | [MP3](docs/media/reanimate-fm-finished-mix.mp3) |

The play buttons open the demo player with native audio controls. The original loop and finished mix are two versions of the same recording; the featured track above is a separate creator-selected highlight.

<details>
<summary>Hackathon project artwork</summary>

![ReAnimate FM — Live loops. AI layers. — Kiroween 2026](docs/media/reanimate-fm-devpost-thumbnail.png)

</details>

## How it works

ReAnimate FM brings an analog mixer back to life as an AI instrument. The **KORG Electribe EA-1 mkII** feeds its audio into the **Behringer Xenyx Q802USB**, where it is mixed and sent over USB. That mixed performance is captured, analyzed for tempo, pitch, level and EQ balance, and cut into a bar-aligned loop (16 s by default). **ACE-Step 1.5**, a local open-source music model, generates an AI layer from that loop. The layer is beat-locked and **mixed over your original audio**; it doesn't replace it. You get a full song MP3 plus the original and AI stems as WAVs. Everything is driven from **Kiro IDE** through a custom **MCP server**, with a live **Rust egui + wgpu dashboard**.

## Signal flow

```
KORG Electribe EA-1 mkII  (sound source / analog-modeling synth)
        │  audio output → mixer line input
        ▼
Behringer Xenyx Q802USB  (mix + EQ → USB audio, 16-bit / 48 kHz)
        │  WASAPI or ASIO (via the host)
        ▼
  ┌───────────────────────────────┬──────────────────────────────────┐
  │ reanimate-capture.clap        │ reanimate-feed.exe               │
  │ CLAP plugin in any CLAP host  │ standalone: --device / --wav /   │
  │ (transit, Bitwig, REAPER…)    │ --mock, no DAW needed            │
  └───────────────┬───────────────┴──────────────────┬───────────────┘
                  │  \\.\pipe\reanimatefm  (8-byte framed PCM)
                  ▼
┌──────────────────────────────────────────────────────────────────┐
│  ReAnimate FM MCP server  (mcp-server/, Node.js + TypeScript)    │
│  named-pipe SERVER → live analysis → 4 s capture → features →    │
│  prompt → ACE-Step 1.5 (localhost) → ffmpeg 320 kbps MP3         │
│                                                                  │
│  MCP over stdio (Kiro):  reanimatefm_start / _status / _list /   │
│                          _download / _stop / _live               │
│  HTTP feed 127.0.0.1:3722: /visualizer/latest, /artifacts, …     │
└──────────────────────────────────┬───────────────────────────────┘
                                   ▼
             Rust visualizer: VU, waveform, EQ bands, BPM, pitch,
             job status, Generate/Stop buttons, track list (▶ Play)
```

## Quick start (simulate mode: no hardware, no GPU)

```powershell
cd mcp-server
npm install --legacy-peer-deps
npm approve-scripts ffmpeg-static; npm rebuild ffmpeg-static   # bundled ffmpeg (or set FFMPEG_PATH)
npm run build
npm run demo                      # standalone server + visualizer feed on :3722

# second terminal
cd visualizer; cargo run --release
```

Click **⏺ Generate** in the dashboard. Simulate mode feeds a synthetic 120 BPM signal (A4 tone, kick, hats) through the **real** feature extractor. It then renders a 30 s track with a **procedural synthesizer**, which is clearly labeled `simulate-synth` and is **not AI**. Tempo, key and mix follow the detected features. MP3s land in `output/artifacts/`.

From Kiro, the `.kiro/settings/mcp.json` entry starts the same server over stdio: call `reanimatefm_start`, then `reanimatefm_status`.

Full setup, real-hardware mode and ACE-Step: **[INSTALL.md](INSTALL.md)**.

## What is real, and what is not (yet)

| Piece | Status |
|---|---|
| MCP server: 6 tools over stdio, clean JSON-RPC channel | ✅ verified with a raw stdio client |
| Feature extraction: FFT bands, onset-autocorrelation BPM, YIN pitch, RMS | ✅ unit and property tested |
| Named pipe: Node server ↔ Rust client, framing, resync, reconnect | ✅ tested end to end with `reanimate-feed` |
| CLAP plugin `reanimate-capture`: `clap_entry`, audio-ports, real-time-safe `process()` | ✅ C-ABI host test and export check. ⚠️ Not yet loaded in a commercial DAW |
| Live capture from an audio device (WASAPI via `cpal`) | ✅ laptop-mic capture tested; the submitted demo rig routes KORG Electribe EA-1 mkII → Xenyx Q802USB → ReAnimate FM |
| Simulate generator | ✅ procedural synth, labeled as such, not AI |
| ACE-Step 1.5 adapter (`/release_task`, `/query_result`, `/v1/audio`, multipart reference clip) | ✅ Real AI generation verified end to end on CPU: 10 s track in 188 s ([timings](INSTALL.md#ace-step-status)) |
| Overlay: bar-aligned loop, ACE-Step `cover` layer, beat-locked mix, WAV stems | ✅ unit tested; cover on turbo verified (8 s layer locked within 10 ms) |
| Visualizer: live feed, controls, track list | ✅ |
| Mixer knob, EQ, phantom-power and compressor state | ❌ The Q802USB is analog and doesn't report its knobs over USB. The `ControlEvent` path exists for future hardware or manual input only. |

## Repository

```
.kiro/          Kiro steering, specs, custom agents, hooks, MCP config
acestep/        ACE-Step 1.5 (git submodule → ace-step/ACE-Step-1.5, MIT)
clap-plugin/    Rust: CLAP plugin (cdylib) + reanimate-feed.exe + 13 unit tests
mcp-server/     TypeScript MCP server + 17 jest tests (PBT, DSP, pipe, end-to-end)
visualizer/     Rust egui + wgpu dashboard
output/         Generated MP3s and JSON sidecars
```

## Tests

```powershell
cd mcp-server; npm test          # 17 tests: PBT invariants, DSP, pipe server, simulate E2E
cd clap-plugin; cargo test       # 13 tests: ring buffer, framing, chunker, C-ABI host
```

## Kiro features used

Specs (requirements → design → tasks), steering (`architecture.md`, `resurrection-rules.md`), custom agents (`hardware-bridge-architect`, `ai-music-integrator`), hooks (type-check on save, DEVPOST notes on task completion), and MCP (this server plus filesystem access to `docs/` and `output/`).

## Hardware

- **KORG Electribe EA-1 mkII:** analog-modeling synthesizer and sequencer; the source of the sounds in this demo. Audio output feeds the Xenyx line input.

- **Behringer Xenyx Q802USB:** 8-input analog mixer with a built-in USB audio codec (16-bit / 48 kHz stereo). EQ: 80 Hz / 2.5 kHz / 12 kHz.
- **Host:** any CLAP host (for example [transit](https://github.com/transit-audio/transit), Bitwig, REAPER), or no DAW at all with `reanimate-feed --device "USB Audio CODEC"`.
