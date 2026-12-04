# DJlog — ReAnimate FM: Get Down with Kiro
### Kiroween 2026 · Resurrection Category · Apache 2.0

> **GitHub:** https://github.com/salvation06/DJlog-ReAnimateFM  
> **Category:** Resurrection: bringing analog hardware back to life through AI  
> **Problem:** Musicians and producers own analog gear that sits disconnected from modern AI creative tools. AI music generators replace what you play instead of building on it, and there's no bridge between a physical mixer and a local model that could jam with it. ReAnimate FM builds that bridge.

---

## Inspiration

Analog mixers never actually died. They just got left behind.

The Behringer Xenyx Q802USB is a workhorse: XLR inputs, a real 3-band EQ, phantom power, a hardware compressor and a USB audio codec. In our rig a **KORG Electribe** runs into it. But in 2026 that gear sits next to AI music tools that have no idea it exists. You can type a prompt and get a track, but you can't play a loop into an AI and have it **play along**, adding a part that locks to your groove while your own sound stays in the mix.

That gap is the problem ReAnimate FM solves. The idea was simple: what if the mixer *was* the prompt? Your live loop's tempo, pitch, energy and the audio itself become the seed for an AI layer. That layer is mixed **on top of** what you played, not swapped in for it, and the whole thing can be triggered from Kiro IDE with one tool call.

The Kiroween "Resurrection" category made this the right moment to build it. Analog hardware isn't dead. It just needed a modern nervous system.

---

## What It Does

ReAnimate FM is a **custom MCP (Model Context Protocol) server** that connects a Behringer Xenyx Q802USB analog mixer to **ACE-Step 1.5**, a local, open-source AI music model. It produces a finished song in which **your original audio and an AI-generated layer play together**, and it saves both as separate stems.

**The user experience in five steps:**

1. **Plug in** the Xenyx and play: an Electribe pattern, guitar, keys, vocals, anything through the mixer.
2. **Hit Generate** in the live dashboard, or call `reanimatefm_start` from Kiro IDE.
3. **Keep playing** while ReAnimate FM records a **16-second loop** (configurable 4–60 s). The loop is cut to whole bars at the detected tempo, and the loop point is fine-tuned so it repeats without a flam.
4. **ACE-Step builds an AI layer from your loop.** By default it's a hard-hitting drum beat (the prompt is configurable). The layer is **phase-locked to your beat** and level-matched.
5. **Get a song:** your loop alone as the intro, then your loop plus the AI layer, looped to 60 s with a fade-out, as a 320 kbps MP3. You also get **`original.wav` + `layer.wav` stems** that line up sample-for-sample, ready to drop into a DAW.

**What the system measures from your signal:**
- RMS level (dBFS)
- Tempo, from onset autocorrelation with an octave check, or set explicitly with `LOOP_BPM` (the Electribe shows its tempo, so why guess?)
- Dominant pitch, from YIN with a median over several windows
- 3-band FFT energy for low, mid and high (20–250 Hz, 250 Hz–6 kHz, 6–20 kHz)

**What those measurements become:**
- The features turn into musical language. High bass energy and a fast tempo become "heavy bass, uptempo, driving rhythm". A quiet signal with rolled-off highs becomes "sparse, warm dark tone".
- That caption, the detected BPM and **the loop itself** (as source audio) go to ACE-Step's `cover` task. The model re-renders your loop as the requested layer, so the result inherits your loop's timing. ReAnimate FM then aligns it, mixes it over the original and arranges the song.

**Key properties:**
- **Additive, not replacement.** Your analog sound is always in the result. The AI is the second musician.
- **Runs entirely locally.** No cloud, no API fees, and no audio leaves the machine. Verified on a **CPU-only laptop** (Intel Iris, no CUDA).
- **Simulate mode.** The whole pipeline runs with a synthetic 120 BPM signal and no mixer or GPU, for demos and CI. In this mode the generator is a procedural synthesizer, clearly labeled `simulate-synth` and never presented as AI.
- **Live Rust dashboard** (egui + wgpu) shows the signal as it flows and manages every track you make.

---

## How We Built It

ReAnimate FM is a four-layer system in two languages, with Kiro IDE driving the architecture from day one.

### Layer 1: Audio capture in Rust (`clap-plugin/`)

Windows exposes the Xenyx as a standard USB audio device ("USB Audio CODEC", 48 kHz). There are two ways in:

- **`reanimate-feed.exe`** captures the mixer **directly over WASAPI** via `cpal`. No DAW is needed. It also has `--wav` (a loop from file) and `--mock` (a synthetic signal) modes for testing the real pipe without hardware.
- **`reanimate-capture.clap`** is a real CLAP plugin (`clap_entry` export, audio ports, a real-time-safe `process()`) for any CLAP host.

The key design constraint, raised by the DivaSwarm Skeptic, is that **no syscall may run inside the audio callback**. Writing to a named pipe from the real-time thread causes xruns. So the callback pushes into a **lock-free SPSC ring buffer** with no allocation, and a dedicated writer thread drains it to the pipe.

Each message on `\\.\pipe\reanimatefm` uses an **8-byte framing header**: magic `RENM` (4 bytes), type (1 byte: PCM or JSON control) and payload length (3 bytes). A PCM payload carries a timestamp, a sequence number and interleaved 16-bit stereo. The Node reader re-syncs by scanning for the magic bytes after a partial write, and the Rust client reconnects every 500 ms if the server restarts.

### Layer 2: Node.js MCP server (`mcp-server/`)

The MCP server is the brain. It's TypeScript, structured in three tiers with no imports across tiers:

- **Features** (`src/features/`):
  - the named-pipe **server**
  - an always-on live analyzer feeding the dashboard
  - the capture buffer
  - DSP (FFT bands, BPM, YIN pitch)
  - prompt building
- **Adapters** (`src/adapters/`): ACE-Step 1.5 lifecycle and REST calls, behind the `SongGenerationAdapter` interface
- **Output** (`src/output/`):
  - the **`LayerMixer`** overlay engine: loop finding, beat alignment, level match, arrangement
  - ffmpeg MP3 encoding
  - the artifact store (JSON sidecars, WAV stems)
  - the dashboard's HTTP feed

Every real implementation has a mock behind the same interface, and `ServiceFactory.ts` picks between them based on `REANIMATEFM_MODE`.

**Six MCP tools:** `reanimatefm_start`, `reanimatefm_status`, `reanimatefm_list`, `reanimatefm_download`, `reanimatefm_stop` and `reanimatefm_live` (the current level, BPM, pitch and bands). `start` returns a `jobId` immediately, and you poll `status`.

### The overlay engine (`LayerMixer.ts`)

This is the part that makes the AI *play along* instead of taking over:

1. **`findLoop`:** picks an even number of whole bars near the requested length. It then searches ±2 % for the loop length whose onset envelope at the loop point best matches the start. A BPM estimate that's off by one still loops cleanly.
2. **`alignLayer`:** cross-correlates the onset envelopes of the loop and the AI layer within ±½ beat and shifts the layer onto your groove.
3. **`matchLevel` + `arrange`:**
   - matches the layer's level to your loop
   - plays an intro of the original alone (`INTRO_LOOPS`), then the original plus the layer
   - loops to `SONG_SECONDS`, fades out over 2 s and normalizes to -1 dBFS
4. **Stems:** `{jobId}.original.wav` and `{jobId}.layer.wav` are the same length and in phase.

Decoding the finished MP3 confirms the overlay. In the song made from the live Electribe loop, the intro matches the original exactly (correlation **1.000**). The next section contains both the original (**0.79**) and the AI layer (**0.61**).

### Layer 3: ACE-Step 1.5 (`acestep/`)

ACE-Step 1.5 is a local Python/FastAPI server. The adapter speaks its real API:
- `POST /release_task`, a multipart upload with `task_type=cover`, the loop as `src_audio`, `audio_cover_strength`, BPM and duration
- `POST /query_result` to poll
- `GET /v1/audio` to download the result

The adapter also manages the server's lifecycle:
- **Recognizes ACE-Step by its health response** (`"service": "ACE-Step API"`), so another service sitting on the port is never mistaken for it.
- **Starts the server if needed** with `uv run acestep-api`, with the 5 Hz LM disabled to save RAM, and waits up to 15 minutes for the first model load.
- **Handles failures:** survives transient poll errors, enforces a job timeout, and kills the whole uv → Python process tree on shutdown.

Measured on the CPU-only dev laptop (i7-1065G7, 32 GB):

| Item | Value |
|---|---|
| Model weights | 9.4 GB |
| Server cold start | ~2 min 40 s |
| Server RAM | ~12.6 GB |
| 8 s AI layer, 4 steps | 56 s |
| **Live Electribe → Xenyx run: 16 s capture → AI layer → 64 s overlay song + stems** | **~4 min 40 s end to end** |

With a CUDA GPU the same pipeline runs at default quality (8 steps) in a fraction of that time.

### Layer 4: Rust dashboard (`visualizer/`)

A native egui + wgpu app with a "neon vinyl" theme. Everything is painted with egui primitives, so there are no image assets to ship. It polls the server every 100 ms and shows:

- **Header:** live / no-audio / offline status, plus BPM and pitch readouts
- **Live meters:** a segmented LED VU meter, the waveform and 3-band EQ bars, and a level-history plot
- **Controls:** ⏺ Generate and ⏹ Stop buttons with capture progress and job status
- **Hero area:** a large vinyl record that spins one revolution per bar at the detected tempo and glows with the input level
- **Track grid:** status, time, song length, loop (bars · seconds), BPM and details, with **▶ Play**, **🎚 Stems** (opens Explorer with the stems selected) and **🗑 Delete** (inline confirm; removes the MP3, sidecar and stems) on each row, plus **Clear failed** for bulk cleanup

The control routes require a custom header, so a web page in the browser can't trigger generation or deletion cross-origin.

### How Kiro IDE Was Used

**Spec-driven development** was the foundation. Before any implementation, the Spec workflow produced `.kiro/specs/analog-ai-synth/`:
- `requirements.md`: functional requirements in EARS format, NFRs and acceptance criteria
- `design.md`: module map, sequence diagram, interface contracts, the wire protocol and property-based test (PBT) invariants
- `tasks.md`: granular tasks across 8 phases, with stubs and interfaces first

With spec-driven development, Kiro was held to the contracts we defined. `PipeReader` existed before `RealPipeReader`, and `SongGenerationAdapter` existed before `AceStepAdapter`. When the AI layer changed from "replace" to "overlay", the change stayed inside one tier: a new `LayerMixer` in `output/`, a new task mode in the adapter, and no change to the pipe, the DSP or the MCP surface.

**Steering documents** in `.kiro/steering/`:
- `architecture.md`: no imports across tiers, contracts first
- `resurrection-rules.md`: every external dependency must be mockable, secrets live in env vars only, and `.kiro/` is never gitignored

**Two custom agents** in `.kiro/agents/`:
- `hardware-bridge-architect`: scoped to `clap-plugin/` and `src/features/`; owns real-time safety and the wire protocol
- `ai-music-integrator`: scoped to `src/adapters/` and `src/output/`; owns the adapter interface and the ACE-Step lifecycle

**Hooks:**
- `on-save-typecheck`: `tsc --noEmit` on every save, plus a check that every real implementation has a mock
- `on-spec-task-complete`: appends a timestamped entry to `DEVPOST_NOTES.md`

**MCP configuration:** `.kiro/settings/mcp.json` registers ReAnimate FM itself as an MCP server for Kiro. The tool we were building was also a tool we used while building it.

**DivaSwarm** (`github.com/salvation06/DivaSwarm`, MIT) ran in two passes:
- **Design pass.** The **Architect** traced the signal chain. The **Skeptic** raised four concrete failure points, the **Believer** answered each with a mitigation, and the **Diva** scored the design 7.5/10. The four fixes went in before scaffolding continued:
  - the lock-free ring buffer
  - the ACE-Step process manager
  - dropping MusicGen over its CC-BY-NC license
  - the 8-byte pipe framing
- **Audit pass.** A **code reviewer**, a **QA tester** and the **skeptic** ran against the scaffold in parallel and found that the parts never actually met (see Challenges). Then came the rule that saved the project: **no agent's "it works" was accepted without command output.**

**Testing:**
- **22 jest tests:**
  - property-based invariants (fast-check)
  - DSP accuracy: 120 BPM and 440 Hz recovered
  - the pipe server
  - the overlay engine (bar cuts, BPM-drift correction, phase lock, "original is kept")
  - a full simulate end-to-end run
- **13 cargo tests:** ring buffer, framing, chunker, and a C-ABI host that drives the plugin through `clap_entry`

---

## Challenges We Ran Into

**The scaffold compiled, but it didn't work.** The audit pass found:
- the plugin DLL exported no `clap_entry`
- **both** ends of the named pipe were clients, so nothing ever connected
- the ACE-Step adapter called endpoints that don't exist
- `console.log` wrote into stdout, which corrupted the MCP JSON-RPC stream
- the dashboard polled a port nobody served
- silence was detected as 200 BPM

Every item was rebuilt and re-verified by running it:
- a raw stdio client confirmed **zero** non-JSON lines on stdout
- a real `reanimate-feed` → pipe → server run produced an MP3

**"It should be an added track, not a replacement."** Our first real AI run gave a nice beat, but the musician's own sample was gone. That's the wrong product. We rebuilt the output stage as an overlay engine, with bar-accurate loop finding, onset-based phase alignment, level matching and arrangement, so the AI is an *added* track. ACE-Step's dedicated "add a track" task (`lego`) needs the base model. The turbo model we can run on CPU supports `cover`, so we use `cover` with the loop as source audio, which keeps the loop's timing, and then lock and mix the result ourselves.

**A capture that never ended.** Longer loops (16 s, plus a 2 s margin) exposed a buffer bug. 18 s of audio is **1,687.5** frames of 1024 samples. The sliding buffer evicted a frame every time it went over capacity, so it never reached "full" and the capture never finished. The old 4 s window happened to be a whole number of frames. We fixed the eviction rule and added a regression test for that exact capacity.

**Tempo you can't hear in 16 seconds.** One Electribe sample was sustained sound with irregular gaps: no steady onsets, and an autocorrelation peak of 0.14 against a 0.3 threshold. Rather than tune the detector until it guessed, we added `LOOP_BPM`. The Electribe knows its tempo, so the musician can just tell us.

**No CUDA GPU.** The dev laptop has Intel Iris graphics. We got ACE-Step 1.5 running on **CPU** without patching its source: LM disabled, models loaded at boot so `/health` means "ready", 4 diffusion steps. Real AI layers render in minutes, not seconds, but they are real, end to end, from the physical mixer.

**Port collisions.** ACE-Step's default port (8001) was already taken by another local service, which answered `/health` with a 404. The adapter now checks the service name in the health response and tells you to pick another port instead of hanging.

**Real-time safety.** Writing to a named pipe from the audio callback causes xruns. The lock-free SPSC ring buffer plus a writer thread, standard in professional plugin frameworks, fixed it.

**TypeScript TS2589.** The MCP SDK's `tool()` overloads combined with Zod generics exceeded TypeScript's instantiation depth. Casting to a narrow `LooseMcpServer` interface for registration fixed it without losing runtime correctness.

---

## Accomplishments That We're Proud Of

**Real hardware, real AI, real overlay.** KORG Electribe → Behringer Xenyx Q802USB → WASAPI → named pipe → feature extraction → ACE-Step 1.5 on a CPU → a beat-locked AI drum layer mixed over the original loop → a 64 s song plus stems. Measured, not mocked.

**The musician stays in the mix.** We verified it from the decoded MP3 (correlation 1.000 against the original in the intro, and both signals present once the AI layer comes in), not from the code's intent.

**Honest by construction.** The simulate generator is labeled `simulate-synth` everywhere. The README has a "what's real and what's not" table. Anything we haven't verified, like loading the plugin in a commercial DAW, is marked as unverified.

**Tested where it counts.** 22 jest and 13 cargo tests, the TypeScript build has zero errors, and both Rust release builds compile clean. The overlay tests check musical properties: a 121 BPM loop with a 120 BPM estimate still loops at 15.87 s, and a layer 100 ms late is pulled back onto the beat within 10 ms.

**Genuinely modular.** Changing the AI layer from replacement to overlay touched one tier. Swapping ACE-Step for another engine means implementing one interface. A second audio source (`reanimate-feed`, alongside the CLAP plugin) needed no server changes.

---

## What We Learned

**Verification beats assertion.** Every serious bug in this project (an empty DLL, two pipe clients, a corrupted stdio stream, a buffer that never fills) was in code that "looked done". What caught them was running the thing and reading the output.

**Listen to the musician, not the spec.** The spec said "generate a track from the input". The person at the mixer wanted something else: *keep my sound and add to it*. Five minutes of feedback changed the product more than any design review.

**Spec-driven contracts make pivots cheap.** Because the tiers were defined first, the overlay pivot took one new module and two adapter options, not a rewrite.

**Mock parity isn't overhead.** Simulate mode let us test capture → features → generation → mix → MP3 before ACE-Step or the mixer was in the loop, and it still runs in CI.

**A multi-agent dialectic finds real bugs.** The Skeptic must cite a concrete constraint, the Believer must supply a working mitigation, and the Diva gives a scored verdict. The result is a ranked list of real defects, not a pile of suggestions.

---

## What's Next for ReAnimate FM

- **True stem generation.** On a GPU machine, use ACE-Step's base model and its `lego` task ("generate the DRUMS track for this audio") so the AI writes a dedicated part instead of re-rendering the loop.
- **Layer picker in the dashboard.** Choose drums, bass, pads or a counter-melody per take, and stack several AI layers over one loop.
- **Continuous jam mode.** Capture, generate the layer and crossfade it in, over and over, for a live AI accompanist that evolves with what you play.
- **DAW round-trip.** Validate the CLAP plugin in Bitwig and REAPER, and write the stems straight into the host's project.
- **Live streaming output.** Push songs to Liquidsoap/Icecast or RTMP.
- **LoRA personalization.** Train ACE-Step LoRAs on a producer's own tracks so the AI layer sounds like *them*.
- **A web control surface** served by the MCP server, so a phone on stage can trigger takes.

---

*DJlog — ReAnimate FM · Kiroween 2026 · Resurrection Category · Apache 2.0*  
*Built with Kiro IDE · DivaSwarm v7.4.0 · ACE-Step 1.5 · Rust (clap-sys, cpal, egui + wgpu) · TypeScript MCP SDK · fast-check*  
*#KiroweenHackathon26*
