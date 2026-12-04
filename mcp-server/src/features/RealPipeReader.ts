import * as net from 'net';
import type { PipeReader, PipeMessage } from './PipeReader.js';
import type { PcmFrame, ControlEvent } from '../types/audio.js';
import { PIPE_MAGIC, PIPE_TYPE_PCM, PIPE_TYPE_CONTROL } from '../types/audio.js';

/** Largest payload we accept; anything bigger is treated as corruption. */
const MAX_PAYLOAD = 64 * 1024;
/** Bounded queue: ~20 s of 512-frame messages. Oldest dropped beyond this. */
const MAX_QUEUE = 2000;
const MAGIC_BYTES = Buffer.from([0x52, 0x45, 0x4e, 0x4d]);

/**
 * Named-pipe SERVER for the capture side. The Node process owns
 * `\\.\pipe\reanimatefm` (net.Server.listen); the CLAP plugin or the
 * `reanimate-feed` binary connects as a client and may reconnect at any time.
 *
 * Wire format (8-byte header):
 *   [4 bytes] magic  = 0x52454E4D ("RENM")
 *   [1 byte]  type   = 0x00 (PCM) | 0x01 (Control JSON)
 *   [3 bytes] length = payload length in bytes (big-endian uint24)
 * PCM payload: timestamp_ms u64 BE | sequence_id u64 BE | i16 BE interleaved stereo.
 */
export class RealPipeReader implements PipeReader {
  private server: net.Server | null = null;
  private socket: net.Socket | null = null;
  private readBuffer: Buffer = Buffer.alloc(0);
  private frameQueue: PipeMessage[] = [];
  private waiter: (() => void) | null = null;
  private droppedFrames = 0;

  constructor(private readonly pipePath: string) {}

  /** True while a capture client is attached to the pipe. */
  get isConnected(): boolean {
    return this.socket !== null && !this.socket.destroyed;
  }

  get isListening(): boolean {
    return this.server?.listening ?? false;
  }

  /** Start listening on the pipe. Resolves once the pipe exists; does not wait for a client. */
  async connect(): Promise<void> {
    if (this.server?.listening) return;
    await new Promise<void>((resolve, reject) => {
      const server = net.createServer((sock) => this.onClient(sock));
      server.once('error', reject);
      server.listen(this.pipePath, () => {
        server.off('error', reject);
        server.on('error', (err) => console.error('[PipeReader] Server error:', err.message));
        this.server = server;
        console.error(`[PipeReader] Listening on ${this.pipePath} — waiting for capture client`);
        resolve();
      });
    });
  }

  private onClient(sock: net.Socket): void {
    if (this.socket && !this.socket.destroyed) {
      console.error('[PipeReader] New capture client replaced the previous one');
      this.socket.destroy();
    }
    console.error('[PipeReader] Capture client connected');
    this.socket = sock;
    this.readBuffer = Buffer.alloc(0);
    sock.on('data', (chunk: Buffer) => this.onData(chunk));
    sock.on('error', (err) => console.error('[PipeReader] Client error:', err.message));
    sock.on('close', () => {
      if (this.socket === sock) {
        this.socket = null;
        console.error('[PipeReader] Capture client disconnected');
      }
      this.wake();
    });
  }

  private onData(chunk: Buffer): void {
    this.readBuffer = this.readBuffer.length === 0 ? chunk : Buffer.concat([this.readBuffer, chunk]);
    this.drainFrames();
    this.wake();
  }

  private wake(): void {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  private push(msg: PipeMessage): void {
    this.frameQueue.push(msg);
    if (this.frameQueue.length > MAX_QUEUE) {
      this.frameQueue.shift();
      if (++this.droppedFrames % 500 === 1) console.error(`[PipeReader] Consumer behind — dropped ${this.droppedFrames} frames`);
    }
  }

  private drainFrames(): void {
    while (this.readBuffer.length >= 8) {
      const magic = this.readBuffer.readUInt32BE(0);
      const len = (this.readBuffer[5]! << 16) | (this.readBuffer[6]! << 8) | this.readBuffer[7]!;
      if (magic !== PIPE_MAGIC || len > MAX_PAYLOAD) {
        // Re-sync: scan forward for the next magic marker.
        const idx = this.readBuffer.indexOf(MAGIC_BYTES, 1);
        this.readBuffer = idx >= 0 ? this.readBuffer.subarray(idx) : this.readBuffer.subarray(Math.max(0, this.readBuffer.length - 3));
        continue;
      }
      const type = this.readBuffer[4]!;
      if (this.readBuffer.length < 8 + len) break;

      const payload = this.readBuffer.subarray(8, 8 + len);
      this.readBuffer = this.readBuffer.subarray(8 + len);

      try {
        if (type === PIPE_TYPE_PCM) {
          this.push(RealPipeReader.parsePcmPayload(payload));
        } else if (type === PIPE_TYPE_CONTROL) {
          const event = JSON.parse(payload.toString('utf8')) as ControlEvent;
          if (typeof event.kind === 'string' && typeof event.value === 'number') this.push(event);
        }
      } catch {
        // Malformed frame — skip and continue (NFR-2)
        console.error('[PipeReader] Skipped malformed frame');
      }
    }
  }

  static parsePcmPayload(payload: Buffer): PcmFrame {
    if (payload.byteLength < 16 || (payload.byteLength - 16) % 2 !== 0) throw new Error('bad pcm payload');
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const timestampMs = Number(view.getBigUint64(0, false));
    const sequenceId = Number(view.getBigUint64(8, false));
    const sampleCount = (payload.byteLength - 16) / 2;
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) samples[i] = view.getInt16(16 + i * 2, false);
    return { samples, timestampMs, sequenceId };
  }

  /**
   * Returns the next queued message, or waits up to 100 ms for one.
   * Always yields to the event loop when empty, so callers can never spin.
   */
  async readFrame(): Promise<PipeMessage | null> {
    if (this.frameQueue.length > 0) return this.frameQueue.shift()!;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { if (this.waiter === done) this.waiter = null; resolve(); }, 100);
      const done = () => { clearTimeout(t); resolve(); };
      this.waiter = done;
    });
    return this.frameQueue.shift() ?? null;
  }

  async disconnect(): Promise<void> {
    this.socket?.destroy();
    this.socket = null;
    const server = this.server;
    this.server = null;
    this.frameQueue = [];
    this.wake();
    if (server) await new Promise<void>((r) => server.close(() => r()));
  }
}
