# DJlog — ReAnimate FM: Get Down with Kiro
### Kiroween 2026 · Resurrection Category · Apache 2.0

> **GitHub:** https://github.com/salvation06/DJlog-ReAnimateFM  
> **Category:** Resurrection — Bringing analog hardware back to life through AI  
> **Problem:** Musicians and producers own analog gear that sits disconnected from modern AI creative tools. There is no bridge between the physical world of knobs, faders, and microphone preamps and the AI music generation systems that could extend what that gear produces. ReAnimate FM builds that bridge.

---

## Inspiration

Analog mixers never actually died — they just got left behind.

The Behringer Xenyx Q802USB is a workhorse piece of gear. XLR inputs, a real 3-band EQ, phantom power for condenser mics, a hardware compressor. Musicians have them on desks all over the world. But in 2026 they sit next to AI music tools that have no idea the mixer exists. You can generate a track with a text prompt, but you cannot feed your live guitar riff into an AI and have it *respond* — building something new that carries the character of what you actually played.

That gap is the problem ReAnimate FM solves. The inspiration was simple: what if the mixer *was* the prompt? What if every knob position, every frequency balance, every dynamic level in your live performance automatically became the seed for an AI-generated track — and you could trigger that entire pipeline from inside Kiro IDE with a single tool call?

The Kiroween "Resurrection" category made this the right moment to build it. Analog hardware is not dead. It just needed a modern nervous system.

---

## What It Does

ReAnimate FM is a **custom MCP (Model Context Protocol) streaming server** that bridges a Behringer Xenyx Q802USB analog mixer to ACE-Step 1.5 — a local, open-source AI music generation engine — and delivers a finished MP3 file, all triggered from Kiro IDE.

**The user experience in four steps:**

1. **Plug in** your Behringer Xenyx Q802USB and play something — vocals, guitar, keys, drums, anything through the mixer.
2. **Hit start** in Kiro IDE: `reanimatefm/start`
3. **Watch** the real-time Rust visualizer show your signal — VU meter, waveform, BPM counter, 3-band EQ bars — as the system analyzes 4 seconds of your live input.
4. **Receive** a completed MP3 in `output/artifacts/` — an AI-generated track inspired by what you played, encoded at 320kbps stereo.

**What the system measures from your signal:**
- RMS level (how loud your signal is, in dBFS)
- BPM (tempo detected via onset autocorrelation)
- Dominant pitch (fundamental frequency via YIN algorithm)
- 3-band spectral energy matching the mixer's own EQ bands: 80Hz (bass), 2.5kHz (mids), 12kHz (highs)
- Mixer state: gain, EQ positions, compressor, phantom power

**What those measurements become:**
The feature analysis maps directly to musical language. High bass energy and fast tempo becomes `"heavy bass, uptempo, driving rhythm"`. A quiet signal with rolled-off highs becomes `"ambient, sparse, warm dark tone"`. A microphone with phantom power active suggests `"live microphone, presence"`. That language — plus a base64-encoded WAV clip of your actual playing — goes to ACE-Step 1.5's audio-to-audio endpoint, which generates a full track in response.

**Key properties:**
- Runs entirely locally — no cloud, no API fees, no data leaving your machine
- ACE-Step 1.5 is MIT licensed and runs on consumer hardware
- Full simulate mode: runs the entire pipeline with synthetic audio — no mixer, no GPU required (for demos and CI)
- Real-time Rust visualizer (egui + wgpu) renders the live signal as it flows

---

## How We Built It

ReAnimate FM is a four-layer system built across two languages with Kiro IDE driving every architectural decision from day one.

### Layer 1 — Rust CLAP Plugin (`clap-plugin/`)

The Behringer Xenyx Q802USB presents itself to Windows as a standard USB audio device. The entry point is a **CLAP plugin** (`reanimate-capture`) that runs inside transit DAW (or any CLAP host). The plugin's audio callback fires every ~10ms with 512 stereo PCM frames at 48kHz.

The critical design constraint here — raised by the DivaSwarm Skeptic agent and implemented as the first fix — is that **no syscall can happen inside the ASIO/audio callback**. Calling `WriteFile` on a Windows named pipe from a real-time audio thread causes xruns and crashes. The solution is a **lock-free SPSC ring buffer** (`src/ring_buffer.rs`): the audio callback pushes frames in nanoseconds with zero allocation, and a dedicated pipe writer thread drains the ring buffer at its own pace. This is the same pattern used by professional audio plugin frameworks.

The pipe writer serializes each frame using an **8-byte framing protocol**: 4-byte magic (`RENM`), 1-byte type (PCM or JSON control event), 3-byte payload length. The Node.js reader re-syncs by scanning for magic bytes if a partial write occurs.

### Layer 2 — Node.js MCP Server (`mcp-server/`)

The MCP server is the brain of the system. It is written in TypeScript, structured in three strict tiers with no cross-tier imports:

- **Features tier** (`src/features/`): reads the named pipe, buffers 4 seconds of PCM in a sliding window, extracts signal features, builds the AI prompt
- **Adapters tier** (`src/adapters/`): manages the ACE-Step 1.5 process lifecycle and REST API calls
- **Output tier** (`src/output/`): encodes MP3 via ffmpeg, stores artifacts

Every real implementation has a mock behind the same interface. `ServiceFactory.ts` wires real vs mock based on `REANIMATEFM_MODE`. This made it possible to verify the full pipeline before any hardware or GPU was involved.

The server exposes five MCP tools: `reanimatefm/start`, `reanimatefm/stop`, `reanimatefm/status`, `reanimatefm/list`, `reanimatefm/download`. It also serves a lightweight HTTP feed on port 3722 for the Rust visualizer.

### Layer 3 — ACE-Step 1.5 (`acestep/`)

ACE-Step 1.5 is a local Python/FastAPI server that runs on `localhost:8001`. It accepts a text prompt, an audio reference clip (base64 WAV), and generation parameters. It returns a job ID, which the Node.js adapter polls until the audio is ready to download.

The `AceStepAdapter` manages the Python process automatically: it spawns `uv run acestep-api` on `connect()`, health-checks with `GET /health`, retries three times, and kills the process on `disconnect()`. This means `npm start` is the only command a user needs to run — ACE-Step starts itself.

### Layer 4 — Rust Visualizer (`visualizer/`)

The visualizer is a native Windows application built with **egui** (immediate-mode GUI) and **wgpu** (GPU rendering via WebGPU). It polls `localhost:3722/visualizer/latest` every 100ms and renders at 20fps:

- VU meter (color-coded RMS bar)
- Waveform strip (last 512 samples via egui_plot)
- 3-band EQ bar chart (Low / Mid / High energy)
- 5-second RMS history line
- Job status panel (queued → generating → ready)
- Scrollable artifact list with MP3 duration and job ID

### How Kiro IDE Was Used

**Spec-driven development** was the foundation. Before writing a single line of implementation, the Spec workflow produced three artifacts in `.kiro/specs/analog-ai-synth/`:
- `requirements.md` — 8 functional requirements in EARS format, 6 NFRs, 8 acceptance criteria
- `design.md` — full module map, sequence diagram, all interface contracts, wire protocol spec, PBT invariant specs
- `tasks.md` — 40 granular tasks across 8 phases, all scoped to stubs and interfaces first

This was fundamentally different from vibe coding. With vibe coding you describe what you want and accept whatever comes out. With spec-driven development, Kiro was constrained to the contracts we defined. The `PipeReader` interface existed before `RealPipeReader` was written. `SongGenerationAdapter` existed before `AceStepAdapter`. Every mock was required to exist alongside its real counterpart. The result was a codebase where simulate mode worked end-to-end before any hardware was connected — which proved invaluable for debugging.

**Steering documents** in `.kiro/steering/` enforced two rules across every agent and every surface:
- `architecture.md` — no imports across tier boundaries, all contracts defined
- `resurrection-rules.md` — mockability required for every external dependency, secrets in env vars only, `.kiro/` never gitignored

Steering meant that when any agent generated code, it already knew the contracts. It could not accidentally write an HTTP call in `features/` or a pipe write in an ASIO callback.

**Two custom agents** in `.kiro/agents/` kept concerns separated:
- `hardware-bridge-architect` — scoped exclusively to `clap-plugin/` and `src/features/`, enforced ASIO real-time safety, owned the wire protocol
- `ai-music-integrator` — scoped exclusively to `src/adapters/` and `src/output/`, enforced the adapter interface, owned ACE-Step lifecycle

Having separate agents prevented architectural drift. The hardware agent never touched the AI adapter. The AI agent never touched the pipe framing.

**Hooks** automated the guard rails:
- `on-save-typecheck` — every `.ts` save triggers `tsc --noEmit` and verifies that every new real implementation has a matching mock
- `on-spec-task-complete` — every completed spec task appends a timestamped entry to `DEVPOST_NOTES.md`

**MCP configuration** in `.kiro/settings/mcp.json` registered the ReAnimate FM server itself as an MCP server consumable by Kiro IDE. This created a feedback loop: the tool we were building was also the tool we were using to build it. Agents could call `reanimatefm/status` mid-session to verify the pipeline state.

**DivaSwarm** (`github.com/salvation06/DivaSwarm`, MIT) was loaded as a Kiro skill and run in `diva:` audit mode before any implementation proceeded:
- The **Architect** traced the full signal chain and found three high-risk boundaries
- The **Skeptic** raised four specific, concrete failure points with factual backing
- The **Believer** provided working mitigations for all four
- The **Diva** scored the design 7.5/10 and prescribed exact fixes

All four fixes were implemented before scaffolding continued: lock-free ring buffer, ACE-Step child process manager, removal of MusicGen (CC-BY-NC license conflict), and the 8-byte pipe framing protocol.

**Property-based testing** (`fast-check`) targets two invariants that unit tests cannot exhaustively cover:
- **Analog Bounds Invariant** — for any PCM input including silence, clipping (±32767), and DC offset, `RealFeatureExtractor` must produce all-finite values within defined ranges. 100 runs with arbitrary Int16Array data.
- **Prompt Determinism Invariant** — for any valid `AnalogSignalFrame`, `PromptBuilder.build()` must produce a Zod-valid, non-empty `SongGenerationPrompt`. 200 runs with arbitrary float combinations.

These invariants caught edge cases that standard unit tests miss: specifically, what happens when BPM estimate is exactly 0, or when band energy computes to NaN from a silent buffer. The `clampFinite()` guard in `RealFeatureExtractor` was added after PBT found the NaN path.

---

## Challenges We Ran Into

**ASIO real-time safety** was the first and most consequential challenge. Writing to a Windows named pipe from an audio callback seems natural — the callback has the data, the pipe is the destination — but it causes immediate xruns because `WriteFile` can block. The solution (lock-free SPSC ring buffer + dedicated writer thread) is standard in professional audio development but required understanding the ASIO threading model at a level that the initial design skipped. The DivaSwarm Skeptic flagged this as P0, and the Architect prescribed the exact fix.

**TypeScript TS2589** (`Type instantiation is excessively deep and possibly infinite`) blocked the TypeScript build for several hours. The MCP SDK's `tool()` method has six overloads with deeply-nested generic constraints. When Zod schema types compose with the SDK's internal `CallbackResult` type, TypeScript's instantiation depth limit is exceeded. The fix was to cast `McpServer` to a `LooseMcpServer` interface for the tool registration calls, bypassing overload resolution while preserving full runtime correctness.

**ACE-Step's install path** — `pip install acestep` returns no matching distribution because the package is not on PyPI. It installs via `git clone` + `uv sync`. This is documented clearly in the official repo but cost time to discover.

**No CUDA GPU on the development machine** — the build machine has an Intel Iris Plus integrated GPU with no CUDA support. ACE-Step's full model requires CUDA 12.8. This meant real-mode generation was not testable during development. Simulate mode — which had been designed as a first-class path from the start — became the primary demo path. The design decision to make simulate mode produce a real MP3 through the same encoder as real mode paid off here.

**Pipe framing and resync** — the initial design had no framing protocol on the named pipe, just raw binary. When the Skeptic flagged this as a protocol correctness issue (no way to find frame boundaries after a partial write), the 8-byte header was added. Implementing resync logic in `RealPipeReader` — scanning forward for magic bytes — was straightforward once the protocol was defined.

---

## Accomplishments That We're Proud Of

**The simulate mode works end-to-end.** `REANIMATEFM_MODE=simulate node dist/index.js` runs the entire pipeline — synthetic audio → feature extraction → prompt building → mock generation → ffmpeg → MP3 file — in under 2 seconds with no hardware, no GPU, and no API key. This was deliberate from the first spec task and proved that the architecture was correct before any real dependency was introduced.

**TypeScript typechecks clean.** Zero errors on a 32-file codebase with strict mode enabled, Zod schemas, MCP SDK generics, and three separate interface/implementation pairs per tier. The spec-driven approach — interfaces defined before implementations — made this achievable.

**Both Rust projects compile.** The CLAP plugin (`cargo build`) and the egui visualizer (`cargo build`) both compile cleanly on the first full build. The visualizer compiles a full wgpu + egui + egui_plot + reqwest + tokio dependency tree in one pass.

**The DivaSwarm evaluation was real.** Running four specialized agents (Architect, Skeptic, Believer, Diva) in sequence against the design before writing any code produced four specific, actionable fixes. Every one of them addressed a real bug that would have shown up during testing. The Skeptic's objections were not generic — they cited specific Windows API behavior, TypeScript instantiation depth limits, and open-source license constraints.

**The architecture is genuinely modular.** Swapping the AI engine from ACE-Step to DiffRhythm2 or any future model requires implementing one interface (`SongGenerationAdapter`) and changing one line in `ServiceFactory.ts`. Swapping the audio source from CLAP plugin to direct WASAPI capture requires implementing `AudioSource` and changing one constructor call. The tier boundaries held throughout the entire build.

---

## What We Learned

**Spec-driven development catches architectural mistakes before they cost time.** The most expensive bugs — ASIO real-time violation, pipe protocol ambiguity, MusicGen license contamination — were all caught during the design phase by agents reviewing the spec, not during implementation. Writing `requirements.md` and `design.md` before `index.ts` meant the contracts existed before the code, and the code had to satisfy the contracts rather than inventing its own.

**Mock parity is not optional.** The rule that every real implementation requires a mock behind the same interface felt like overhead at the start. It turned out to be the reason simulate mode worked on day one. Without `MockSongGenerationAdapter` resolving in 80ms, the entire pipeline would have been untestable until ACE-Step was running. The overhead of writing the mock was paid back immediately.

**Steering documents do not slow agents down — they speed them up.** A common assumption is that more constraints mean more friction. The opposite was true. When agents had `architecture.md` as context, they did not need to be reminded about tier boundaries, interface-first design, or mock requirements. They already knew. The steering reduced the number of back-and-forth corrections significantly compared to unconstrained generation.

**Property-based testing finds the edges that examples miss.** The `clampFinite()` guard in `RealFeatureExtractor` was not in the original implementation. PBT found the path where a silent buffer (all-zero samples) produced a `NaN` RMS via `Math.log10(0)`. A unit test with a `[0, 0, 0]` input array would have caught this, but it is easy to forget to write that specific test. The property `for any Int16Array` is impossible to forget.

**Running a multi-agent dialectic (Skeptic/Believer/Diva) produces better decisions than asking a single agent to evaluate a design.** Each persona operates under different constraints. The Skeptic must back every objection with a concrete fact. The Believer must address every objection with a working mitigation. The Diva renders a scored verdict. The process is slower than a single-agent review, but the output is a prioritized list of real bugs with working fixes, not a list of suggestions.

---

## What's Next for ReAnimate FM — Get Down with Kiro

**Direct WASAPI capture without a DAW.** The current hardware path requires transit DAW as a CLAP host. A standalone `reanimate-feed.exe` using `cpal` (a cross-platform Rust audio I/O library) would capture the Xenyx USB codec directly on Windows via WASAPI, with no DAW required. This lowers the barrier to entry significantly.

**Live streaming output.** The MP3 output is a file on disk. The natural next step is pushing the generated track directly to Liquidsoap for crossfaded live streaming over Icecast, or to an RTMP endpoint for YouTube Live. The pipeline already ends with a byte buffer — routing it to a network stream is a one-layer addition.

**Continuous generation mode.** Currently one generation runs per `reanimatefm/start` call. A continuous mode would run the pipeline in a loop — capture 4 seconds, generate, crossfade, repeat — producing a live AI DJ set that evolves with whatever the performer plays through the mixer.

**LoRA personalization.** ACE-Step 1.5 supports lightweight LoRA fine-tuning from a small number of reference tracks. Training a LoRA on a specific producer's style and loading it into the generation pipeline would let the AI output tracks that sound like *that producer* responding to the live input.

**GPU support on the demo machine.** The development machine runs Intel Iris Plus integrated graphics. Connecting a machine with an NVIDIA GPU would enable full real-mode generation and allow timing comparisons between simulate mode and live ACE-Step inference.

**A web control surface.** The Rust visualizer is a native window. A React dashboard served from the MCP server would make the control surface accessible from any device on the local network — including a phone or tablet on stage while the mixer is in use.

**Kiro Crew orchestration.** The current build uses Kiro IDE. Kiro Crew's always-on multi-agent workspace could run `hardware-bridge-architect` and `ai-music-integrator` as persistent background agents — the former monitoring for new pipe frames, the latter queueing generation jobs — while a third agent keeps `DEVPOST_NOTES.md` and the README synchronized with every commit.

---

*DJlog — ReAnimate FM · Kiroween 2026 · Resurrection Category · Apache 2.0*  
*Built with Kiro IDE · DivaSwarm v7.4.0 · ACE-Step 1.5 · transit DAW · egui + wgpu · fast-check*  
*#KiroweenHackathon26*
