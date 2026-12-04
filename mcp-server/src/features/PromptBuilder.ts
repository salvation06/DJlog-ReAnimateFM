import { v4 as uuidv4 } from 'uuid';
import type { AnalogSignalFrame } from '../types/audio.js';
import type { SongGenerationPrompt } from '../types/prompt.js';

export class PromptBuilder {
  constructor(private readonly durationSeconds = 30) {}

  build(frame: AnalogSignalFrame, audioClipBuffer: Buffer, durationSeconds = this.durationSeconds): SongGenerationPrompt {
    const styleHints = this.deriveStyleHints(frame);
    const textPrompt = this.buildTextPrompt(frame, styleHints);
    const audioClipBase64 = audioClipBuffer.length > 0
      ? audioClipBuffer.toString('base64')
      : Buffer.from(this.generateSilenceWav()).toString('base64');

    return {
      id: uuidv4(),
      createdAt: new Date().toISOString(),
      textPrompt,
      audioClipBase64,
      durationSeconds,
      styleHints,
      sourceFrame: frame as unknown as Record<string, unknown>,
    };
  }

  private deriveStyleHints(frame: AnalogSignalFrame): string[] {
    const hints: string[] = [];

    // Energy-based hints
    if (frame.bandEnergyLow > 0.6) hints.push('heavy bass');
    else if (frame.bandEnergyLow < 0.2) hints.push('minimal bass');

    if (frame.bandEnergyHigh > 0.6) hints.push('bright highs');
    else if (frame.bandEnergyHigh < 0.2) hints.push('warm dark tone');

    if (frame.bandEnergyMid > 0.6) hints.push('midrange presence');

    // BPM hints
    if (frame.bpmEstimate >= 140) hints.push('uptempo', 'driving rhythm');
    else if (frame.bpmEstimate >= 100) hints.push('medium tempo');
    else if (frame.bpmEstimate >= 60) hints.push('slow groove');
    else hints.push('ambient');

    // Level hints
    if (frame.rmsDb > -12) hints.push('energetic', 'loud');
    else if (frame.rmsDb < -40) hints.push('sparse', 'minimal');

    // Mixer state hints
    if (frame.mixerState.phantomPower) hints.push('live microphone');
    if (frame.mixerState.compressorActive) hints.push('compressed punch');

    // Pitch hints
    if (frame.dominantPitchHz > 0) {
      hints.push(`melodic reference ${Math.round(frame.dominantPitchHz)} Hz`);
    }

    if (hints.length === 0) hints.push('electronic');
    return hints;
  }

  private buildTextPrompt(frame: AnalogSignalFrame, hints: string[]): string {
    const bpmStr = frame.bpmEstimate > 0 ? ` at ${Math.round(frame.bpmEstimate)} BPM` : '';
    const keyStr = frame.dominantPitchHz > 0
      ? `, centered around ${Math.round(frame.dominantPitchHz)} Hz`
      : '';
    const hintStr = hints.slice(0, 5).join(', ');
    return `Generate a ${hintStr} track${bpmStr}${keyStr}. ` +
      `Low band energy ${(frame.bandEnergyLow * 100).toFixed(0)}%, ` +
      `mid ${(frame.bandEnergyMid * 100).toFixed(0)}%, ` +
      `high ${(frame.bandEnergyHigh * 100).toFixed(0)}%. ` +
      `Overall level ${frame.rmsDb.toFixed(1)} dBFS. ` +
      `Create an added layer that fits on top of this live analog mixer loop.`;
  }

  /** Minimal valid WAV header + silence for when no audio clip is available. */
  private generateSilenceWav(): ArrayBuffer {
    const numSamples = 48000 * 4 * 2; // 4 seconds stereo
    const dataSize = numSamples * 2;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);    // PCM
    view.setUint16(22, 2, true);    // stereo
    view.setUint32(24, 48000, true);
    view.setUint32(28, 48000 * 4, true);
    view.setUint16(32, 4, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);
    // Remaining bytes are zero (silence)
    return buf;
  }
}
