import ffmpeg from 'fluent-ffmpeg';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { Mp3Encoder } from './Mp3Encoder.js';

export class FfmpegMp3Encoder implements Mp3Encoder {
  async encode(inputWavBuffer: Buffer, outputPath: string): Promise<void> {
    // Write WAV to temp file, encode to MP3, clean up
    const tmpWav = path.join(os.tmpdir(), `reanimatefm-${Date.now()}.wav`);
    await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.promises.writeFile(tmpWav, inputWavBuffer);

    return new Promise((resolve, reject) => {
      ffmpeg(tmpWav)
        .audioCodec('libmp3lame')
        .audioBitrate(320)
        .audioChannels(2)
        .audioFrequency(48000)
        .output(outputPath)
        .on('end', () => {
          fs.promises.unlink(tmpWav).catch(() => {});
          resolve();
        })
        .on('error', (err) => {
          fs.promises.unlink(tmpWav).catch(() => {});
          reject(err);
        })
        .run();
    });
  }
}
