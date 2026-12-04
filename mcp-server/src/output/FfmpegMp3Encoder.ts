import ffmpeg from 'fluent-ffmpeg';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { Mp3Encoder } from './Mp3Encoder.js';

/**
 * Resolve the ffmpeg binary: FFMPEG_PATH env wins, then the bundled
 * `ffmpeg-static` binary, then whatever `ffmpeg` is on PATH.
 */
export function resolveFfmpegPath(): string | null {
  const fromEnv = process.env['FFMPEG_PATH'];
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const bundled = require('ffmpeg-static') as string | null;
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch { /* not installed */ }
  return null;
}

export class FfmpegMp3Encoder implements Mp3Encoder {
  constructor() {
    const p = resolveFfmpegPath();
    if (p) ffmpeg.setFfmpegPath(p);
    else console.error('[FfmpegMp3Encoder] No bundled ffmpeg found (run `npm approve-scripts ffmpeg-static && npm rebuild ffmpeg-static`, or set FFMPEG_PATH) — falling back to PATH');
  }

  /** Encode any ffmpeg-readable audio (WAV/FLAC/MP3…) to 320 kbps 48 kHz stereo MP3. */
  async encode(inputAudio: Buffer, outputPath: string): Promise<void> {
    const tmpIn = path.join(os.tmpdir(), `reanimatefm-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.audio`);
    const tmpOut = `${outputPath}.part.mp3`;
    await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.promises.writeFile(tmpIn, inputAudio);
    try {
      await new Promise<void>((resolve, reject) => {
        ffmpeg(tmpIn)
          .audioCodec('libmp3lame')
          .audioBitrate(320)
          .audioChannels(2)
          .audioFrequency(48000)
          .format('mp3')
          .output(tmpOut)
          .on('end', () => resolve())
          .on('error', (err: Error) => reject(err))
          .run();
      });
      // Atomic publish: the MP3 only appears once fully written.
      await fs.promises.rename(tmpOut, outputPath);
    } finally {
      fs.promises.unlink(tmpIn).catch(() => {});
      fs.promises.unlink(tmpOut).catch(() => {});
    }
  }
}
