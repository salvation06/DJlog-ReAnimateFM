import * as net from 'net';
import type { PipeReader, PipeMessage } from './PipeReader.js';
import type { PcmFrame, ControlEvent } from '../types/audio.js';
import { PIPE_MAGIC, PIPE_TYPE_PCM, PIPE_TYPE_CONTROL } from '../types/audio.js';

/**
 * Reads length-prefixed binary frames from the Windows named pipe.
 *
 * Wire format (8-byte header):
 *   [4 bytes] magic  = 0x52454E4D ("RENM")
 *   [1 byte]  type   = 0x00 (PCM) | 0x01 (Control JSON)
 *   [3 bytes] length = payload length in bytes (big-endian uint24)
 */
export class RealPipeReader implements PipeReader {
  private socket: net.Socket | null = null;
  private readBuffer: Buffer = Buffer.alloc(0);
  private frameQueue: PipeMessage[] = [];
  private _isConnected = false;

  constructor(private readonly pipePath: string) {}

  get isConnected(): boolean {
    return this._isConnected;
  }

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.pipePath);
      sock.on('connect', () => {
        this.socket = sock;
        this._isConnected = true;
        resolve();
      });
      sock.on('data', (chunk: Buffer) => this.onData(chunk));
      sock.on('error', (err) => {
        this._isConnected = false;
        reject(err);
      });
      sock.on('close', () => {
        this._isConnected = false;
      });
    });
  }

  private onData(chunk: Buffer): void {
    this.readBuffer = Buffer.concat([this.readBuffer, chunk]);
    this.drainFrames();
  }

  private drainFrames(): void {
    while (this.readBuffer.length >= 8) {
      const magic = this.readBuffer.readUInt32BE(0);
      if (magic !== PIPE_MAGIC) {
        // Re-sync: scan forward for magic bytes
        const idx = this.readBuffer.indexOf(Buffer.from([0x52, 0x45, 0x4e, 0x4d]), 1);
        this.readBuffer = idx >= 0 ? this.readBuffer.subarray(idx) : Buffer.alloc(0);
        continue;
      }
      const type = this.readBuffer[4]!;
      const len = (this.readBuffer[5]! << 16) | (this.readBuffer[6]! << 8) | this.readBuffer[7]!;
      if (this.readBuffer.length < 8 + len) break;

      const payload = this.readBuffer.subarray(8, 8 + len);
      this.readBuffer = this.readBuffer.subarray(8 + len);

      try {
        if (type === PIPE_TYPE_PCM) {
          const frame = this.parsePcmPayload(payload);
          this.frameQueue.push(frame);
        } else if (type === PIPE_TYPE_CONTROL) {
          const event: ControlEvent = JSON.parse(payload.toString('utf8'));
          this.frameQueue.push(event);
        }
      } catch {
        // Malformed frame — skip and continue (Skeptic's NFR-2 requirement)
        console.warn('[PipeReader] Skipped malformed frame');
      }
    }
  }

  private parsePcmPayload(payload: Buffer): PcmFrame {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const timestampMs = Number(view.getBigUint64(0, false));
    const sequenceId = Number(view.getBigUint64(8, false));
    const sampleCount = (payload.byteLength - 16) / 2;
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      samples[i] = view.getInt16(16 + i * 2, false);
    }
    return { samples, timestampMs, sequenceId };
  }

  async readFrame(): Promise<PipeMessage | null> {
    if (this.frameQueue.length > 0) return this.frameQueue.shift()!;
    if (!this._isConnected) return null;
    // Poll with backoff
    await new Promise((r) => setTimeout(r, 5));
    return this.frameQueue.shift() ?? null;
  }

  async disconnect(): Promise<void> {
    this.socket?.destroy();
    this.socket = null;
    this._isConnected = false;
  }
}
