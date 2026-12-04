import * as path from 'path';

export type RunMode = 'real' | 'simulate';

export interface Config {
  mode: RunMode;
  pipePath: string;
  aceStepBaseUrl: string;
  aceStepStartCmd: string;
  aceStepDir: string;
  aceStepApiKey: string | null;
  aceStepStartTimeoutMs: number;
  aceStepJobTimeoutMs: number;
  aceStepInferenceSteps: number;
  aceStepUseReference: boolean;
  outputDir: string;
  visualizerPort: number;
  /** Loop length the user asks for (CAPTURE_SECONDS); the loop is cut to whole bars. */
  captureSeconds: number;
  /** Seconds of audio actually recorded: captureSeconds + 2 s margin for loop-point search. */
  frameBufferSeconds: number;
  /** Fail a capture that receives no audio for this long. */
  captureTimeoutMs: number;
  /** Length of the arranged song (original loop + AI layer, looped). */
  songSeconds: number;
  /** How the AI layer is made: 'cover' = time-aligned from the loop, 'text2music' = new part at the loop's BPM. */
  layerMode: 'cover' | 'text2music';
  /** What the AI layer should be (prepended to the style hints). */
  layerPrompt: string;
  /** 0..1: how closely a cover layer follows the captured loop (ACE-Step audio_cover_strength). */
  coverStrength: number;
  originalGain: number;
  layerGain: number;
  introLoops: number;
  /** Known tempo of the source (e.g. the Electribe's BPM). 0 = detect from audio. */
  loopBpm: number;
  sampleRate: number;
}

/** Repo root: this file compiles to mcp-server/dist/config.js (or runs from mcp-server/src). */
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

function getMode(): RunMode {
  return process.env['REANIMATEFM_MODE'] === 'simulate' ? 'simulate' : 'real';
}

function int(name: string, fallback: number): number {
  const v = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function num(name: string, fallback: number, min: number, max: number): number {
  const v = parseFloat(process.env[name] ?? '');
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

export function loadConfig(): Config {
  return {
    mode: getMode(),
    pipePath: process.env['REANIMATEFM_PIPE'] ?? '\\\\.\\pipe\\reanimatefm',
    aceStepBaseUrl: (process.env['ACESTEP_URL'] ?? 'http://127.0.0.1:8001').replace(/\/+$/, ''),
    aceStepStartCmd: process.env['ACESTEP_CMD'] ?? 'uv run acestep-api',
    aceStepDir: path.resolve(REPO_ROOT, process.env['ACESTEP_DIR'] ?? 'acestep'),
    aceStepApiKey: process.env['ACESTEP_API_KEY'] || null,
    aceStepStartTimeoutMs: int('ACESTEP_START_TIMEOUT_MS', 15 * 60 * 1000),
    aceStepJobTimeoutMs: int('ACESTEP_JOB_TIMEOUT_MS', 30 * 60 * 1000),
    aceStepInferenceSteps: int('ACESTEP_STEPS', 8),
    aceStepUseReference: process.env['ACESTEP_USE_REFERENCE'] !== 'false',
    outputDir: path.resolve(REPO_ROOT, process.env['OUTPUT_DIR'] ?? 'output/artifacts'),
    visualizerPort: int('VIZ_PORT', 3722),
    captureSeconds: num('CAPTURE_SECONDS', 16, 4, 60),
    frameBufferSeconds: num('CAPTURE_SECONDS', 16, 4, 60) + 2,
    captureTimeoutMs: int('CAPTURE_TIMEOUT_MS', 30_000),
    songSeconds: num('SONG_SECONDS', 60, 10, 600),
    layerMode: process.env['LAYER_MODE'] === 'text2music' ? 'text2music' : 'cover',
    layerPrompt: process.env['LAYER_PROMPT'] ?? 'hard-hitting drum beat, punchy kick and snare, crisp hi-hats, percussion groove',
    coverStrength: num('ACESTEP_COVER_STRENGTH', 0.6, 0, 1),
    originalGain: num('MIX_ORIGINAL_GAIN', 1.0, 0, 2),
    layerGain: num('MIX_LAYER_GAIN', 0.8, 0, 2),
    introLoops: num('INTRO_LOOPS', 1, 0, 8),
    loopBpm: num('LOOP_BPM', 0, 0, 300),
    sampleRate: 48000,
  };
}
