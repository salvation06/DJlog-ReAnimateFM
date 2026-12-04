import * as fs from 'fs';
import { TransientAdapterError, type SongGenerationAdapter } from '../adapters/SongGenerationAdapter.js';
import type { Mp3Encoder } from './Mp3Encoder.js';
import { ArtifactStore } from './ArtifactStore.js';
import type { FeatureExtractor } from '../features/FeatureExtractor.js';
import { PromptBuilder } from '../features/PromptBuilder.js';
import type { MixerState, PcmFrame } from '../types/audio.js';
import type { AudioTrackArtifact } from '../types/artifact.js';
import {
  framesToStereo, toMono, findLoop, slice, encodeWav16, decodeWav, resample,
  alignLayer, fitLayer, matchLevel, arrange, type MixOptions,
} from './LayerMixer.js';

export interface OverlayOptions extends MixOptions {
  /** Requested loop length; the loop is cut to whole bars near this. */
  captureSeconds: number;
  /** Source tempo override (LOOP_BPM); 0 = use the detected BPM. */
  loopBpm?: number;
}

const MAX_TRANSIENT_POLL_ERRORS = 5;

/**
 * Runs one overlay job end to end:
 *   capture → features → loop (whole bars) → prompt → AI layer (adapter) → poll →
 *   download → align layer to the loop → arrange original + layer → MP3 + WAV stems.
 * The original capture is always kept in the song; the AI part is an added track.
 * The artifact is only marked 'ready' after the MP3 exists.
 */
export class JobRunner {
  private promptBuilder: PromptBuilder;
  private cancelled = new Set<string>();

  constructor(
    private readonly adapter: SongGenerationAdapter,
    private readonly encoder: Mp3Encoder,
    private readonly store: ArtifactStore,
    private readonly extractor: FeatureExtractor,
    private readonly overlay: OverlayOptions = { captureSeconds: 16, songSeconds: 60, originalGain: 1, layerGain: 0.8, introLoops: 1 },
    private readonly sampleRate = 48000,
  ) {
    this.promptBuilder = new PromptBuilder(overlay.captureSeconds);
  }

  cancel(jobId: string): void {
    this.cancelled.add(jobId);
  }

  private checkCancelled(jobId: string): void {
    if (this.cancelled.has(jobId)) throw new Error('Cancelled by stop');
  }

  async run(jobId: string, frames: PcmFrame[], mixerState: MixerState): Promise<AudioTrackArtifact> {
    try {
      const signalFrame = this.extractor.extract(frames, mixerState);
      if (this.overlay.loopBpm && this.overlay.loopBpm >= 40) signalFrame.bpmEstimate = this.overlay.loopBpm;
      const captured = framesToStereo(frames, this.sampleRate);
      const loopInfo = findLoop(toMono(captured), this.sampleRate, signalFrame.bpmEstimate, this.overlay.captureSeconds);
      const original = slice(captured, 0, loopInfo.length);
      const loopWav = encodeWav16(original);
      const prompt = this.promptBuilder.build(signalFrame, loopWav, round(loopInfo.seconds, 3));
      const originalPath = this.store.stemPathFor(jobId, 'original');
      await fs.promises.writeFile(originalPath, loopWav);
      this.store.update(jobId, {
        loopSeconds: round(loopInfo.seconds, 2),
        loopBars: loopInfo.bars,
        stems: { original: originalPath, layer: null },
        status: 'queued',
        promptId: prompt.id,
        engine: this.adapter.engineName,
        textPrompt: prompt.textPrompt,
        styleHints: prompt.styleHints,
        message: 'Prompt built from captured audio',
        features: {
          rmsDb: round(signalFrame.rmsDb, 1),
          bpmEstimate: round(signalFrame.bpmEstimate, 1),
          dominantPitchHz: round(signalFrame.dominantPitchHz, 1),
          bandEnergyLow: round(signalFrame.bandEnergyLow, 3),
          bandEnergyMid: round(signalFrame.bandEnergyMid, 3),
          bandEnergyHigh: round(signalFrame.bandEnergyHigh, 3),
        },
      });

      await this.adapter.connect((message) => this.store.update(jobId, { message }));
      this.checkCancelled(jobId);

      const genId = await this.adapter.generate(prompt);
      this.store.update(jobId, { status: 'generating', aceStepGenerationId: genId, message: `Generating with ${this.adapter.engineName}…` });

      const started = Date.now();
      const deadline = started + this.adapter.jobTimeoutMs;
      let transientErrors = 0;
      let ready = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, this.adapter.pollIntervalMs));
        this.checkCancelled(jobId);
        try {
          const status = await this.adapter.pollStatus(genId);
          transientErrors = 0;
          if (status === 'failed') throw new Error(`${this.adapter.engineName} reported failure`);
          if (status === 'ready') { ready = true; break; }
          this.store.update(jobId, {
            status: 'generating',
            message: `Generating with ${this.adapter.engineName}… ${Math.round((Date.now() - started) / 1000)} s`,
          });
        } catch (err) {
          if (err instanceof TransientAdapterError && ++transientErrors < MAX_TRANSIENT_POLL_ERRORS) {
            console.error(`[JobRunner] Poll error ${transientErrors}/${MAX_TRANSIENT_POLL_ERRORS}: ${err.message}`);
            continue;
          }
          throw err;
        }
      }
      if (!ready) throw new Error(`Timed out after ${Math.round(this.adapter.jobTimeoutMs / 1000)} s waiting for ${this.adapter.engineName}`);

      this.store.update(jobId, { message: 'Overlaying AI layer on the original…' });
      const audio = await this.adapter.downloadResult(genId);
      const rawLayer = resample(decodeWav(audio), this.sampleRate);
      const offset = alignLayer(toMono(original), toMono(rawLayer), this.sampleRate, loopInfo.bpm);
      const layer = matchLevel(fitLayer(rawLayer, original.L.length, offset), original);
      const layerPath = this.store.stemPathFor(jobId, 'layer');
      await fs.promises.writeFile(layerPath, encodeWav16(layer));
      const song = arrange(original, layer, this.overlay);
      const songWav = encodeWav16(song);

      this.store.update(jobId, { message: 'Encoding 320 kbps MP3…' });
      const mp3Path = this.store.mp3PathFor(jobId);
      try {
        await this.encoder.encode(songWav, mp3Path);
      } catch (err) {
        throw new Error(`MP3 encode failed: ${(err as Error).message}`);
      }
      const stat = await fs.promises.stat(mp3Path);
      this.store.update(jobId, {
        status: 'ready',
        mp3Path,
        mp3SizeBytes: stat.size,
        durationSeconds: wavDurationSeconds(songWav) ?? round((stat.size * 8) / 320_000, 1),
        layerOffsetMs: round((offset / this.sampleRate) * 1000, 1),
        stems: { original: originalPath, layer: layerPath },
        completedAt: new Date().toISOString(),
        message: `Done: ${loopInfo.bars ? `${loopInfo.bars}-bar` : `${round(loopInfo.seconds, 1)} s`} loop + AI layer, ${round(song.L.length / this.sampleRate, 0)} s song`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[JobRunner] Job ${jobId} failed: ${msg}`);
      this.store.update(jobId, { status: 'failed', error: msg, message: msg, completedAt: new Date().toISOString() });
    } finally {
      this.cancelled.delete(jobId);
    }
    return this.store.get(jobId)!;
  }

  /** 16-bit stereo WAV of the captured window (the audio reference clip). */
  framesToWav(frames: PcmFrame[]): Buffer {
    const total = frames.reduce((s, f) => s + f.samples.length, 0);
    const dataSize = total * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(2, 22); buf.writeUInt32LE(this.sampleRate, 24); buf.writeUInt32LE(this.sampleRate * 4, 28);
    buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
    const pcm = new Int16Array(buf.buffer, buf.byteOffset + 44, total);
    let o = 0;
    for (const f of frames) { pcm.set(f.samples, o); o += f.samples.length; }
    return buf;
  }
}

function round(v: number, dp: number): number {
  const m = 10 ** dp;
  return Math.round(v * m) / m;
}

/** Duration of a canonical PCM WAV buffer, or null if not a WAV. */
function wavDurationSeconds(buf: Buffer): number | null {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12, byteRate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(off + 16);
    if (id === 'data') return byteRate > 0 ? round(Math.min(size, buf.length - off - 8) / byteRate, 1) : null;
    off += 8 + size + (size % 2);
  }
  return null;
}
