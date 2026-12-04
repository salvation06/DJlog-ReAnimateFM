# THE_PULSE.md — ReAnimate FM Project State

## STATE
- **Phase:** Phase 8 — Integration. All audit blockers rebuilt + verified 2026-12-03.
- **Deadline:** December 4, 2026 2:00 PM PT
- **Turn Count Since Last Pulse:** 0
- **Blocked Items:** none. ACE-Step serving on 127.0.0.1:8011 (8001 = Docker atmintis-chromadb-1, do not touch)

## Verified 2026-12-03 (rebuild)
- jest 17/17 (PBT, DSP, pipe server, simulate E2E); cargo test 13/13; tsc 0 errors; cargo release 0 warnings
- DLL exports exactly `clap_entry`; reanimate-feed --mock/--wav/--device verified (94 fps, reconnect)
- MCP stdio: 6 tools (reanimatefm_*), 0 non-JSON stdout lines, start→ready ~10 s, clean exit on stdin close
- Real mode over pipe (reanimate-feed → server → MP3) 8.3 s; simulate features: 120 BPM / 440 Hz correct
- Visualizer: live feed on 127.0.0.1:3722, Generate/Stop buttons, track list, forced dark theme

## Done
- console.log→stderr; pipeline no-spin monitor loop; Node = pipe SERVER; HTTP viz feed; bundled ffmpeg-static; cross-env scripts; jest mapper
- DSP rewrite (FFT bands, onset-ACF BPM + octave check, YIN multi-window pitch)
- Procedural 30 s simulate synth (labeled `simulate-synth`, not AI); artifacts persisted with JSON sidecars
- AceStepAdapter rewritten for /release_task + /query_result + /v1/audio + multipart ref_audio
- Real CLAP plugin + reanimate-feed (by executor agent)
- README rewritten honestly; PROJECT_SPEC §2/3/5/8/9/11/12/13/15 updated; architecture.md false claims fixed

## 2026-12-04: Overlay rebuild (owner: "AI should be an added track, not a replacement; ≥15 s sample")
- New output/LayerMixer.ts: findLoop (whole bars + loop-point refine), alignLayer, matchLevel, arrange (intro → loop+layer → fade, -1 dBFS)
- ACE-Step cover mode (src_audio = loop) is the default layer; turbo has no lego/complete (base model needed)
- CAPTURE_SECONDS=16, SONG_SECONDS=60, LAYER_MODE, LAYER_PROMPT, ACESTEP_COVER_STRENGTH, MIX_*_GAIN, INTRO_LOOPS
- Stems: {jobId}.original.wav + {jobId}.layer.wav; capture timeout now idle-based; jest 21/21
- Q802USB appears as mono "Microphone (USB Audio CODEC )"; owner's first level was -38 dB (too low)

## Next Move
1. DONE: real ACE-Step E2E on CPU, 10 s / 4 steps = 188 s; docs updated; dashboard restyled (neon vinyl theme)
2. Owner: test UI (`npm run demo` + visualizer), plug in Q802USB (`reanimate-feed --device "USB Audio CODEC"`), load .clap in a DAW
3. Owner sign-off → commit, tag v1.0.0, release (T8.3–T8.5)
