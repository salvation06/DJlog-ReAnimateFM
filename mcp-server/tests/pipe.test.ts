import * as net from 'net';
import { RealPipeReader } from '../src/features/RealPipeReader.js';
import { isPcmFrame, isControlEvent, type PipeMessage } from '../src/features/PipeReader.js';

const PIPE = process.platform === 'win32'
  ? `\\\\.\\pipe\\reanimatefm-test-${process.pid}`
  : `/tmp/reanimatefm-test-${process.pid}.sock`;

function header(type: number, len: number): Buffer {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(0x52454e4d, 0); h[4] = type; h[5] = (len >> 16) & 0xff; h[6] = (len >> 8) & 0xff; h[7] = len & 0xff;
  return h;
}
function pcmMsg(seq: number, samples: number[]): Buffer {
  const p = Buffer.alloc(16 + samples.length * 2);
  p.writeBigUInt64BE(1700000000000n, 0); p.writeBigUInt64BE(BigInt(seq), 8);
  samples.forEach((s, i) => p.writeInt16BE(s, 16 + i * 2));
  return Buffer.concat([header(0, p.length), p]);
}

async function readN(reader: RealPipeReader, n: number): Promise<PipeMessage[]> {
  const out: PipeMessage[] = [];
  const until = Date.now() + 5000;
  while (out.length < n && Date.now() < until) {
    const m = await reader.readFrame();
    if (m) out.push(m);
  }
  return out;
}

describe('RealPipeReader (named pipe SERVER)', () => {
  it('accepts a client, parses PCM + control frames, resyncs past garbage, survives reconnect', async () => {
    const reader = new RealPipeReader(PIPE);
    await reader.connect();
    expect(reader.isConnected).toBe(false);

    const c1 = net.createConnection(PIPE);
    await new Promise((r) => c1.once('connect', r));
    const ctrl = Buffer.from(JSON.stringify({ timestampMs: 1, kind: 'GainChange', channel: 1, value: 0.8 }));
    // Garbage, then a PCM frame split across two writes, then a control event.
    const pcm = pcmMsg(7, [1, -2, 32767, -32768]);
    c1.write(Buffer.from([0xde, 0xad, 0xbe]));
    c1.write(pcm.subarray(0, 5));
    await new Promise((r) => setTimeout(r, 20));
    c1.write(Buffer.concat([pcm.subarray(5), header(1, ctrl.length), ctrl]));

    const msgs = await readN(reader, 2);
    expect(msgs).toHaveLength(2);
    expect(isPcmFrame(msgs[0]!)).toBe(true);
    if (isPcmFrame(msgs[0]!)) {
      expect(msgs[0].sequenceId).toBe(7);
      expect(msgs[0].timestampMs).toBe(1700000000000);
      expect(Array.from(msgs[0].samples)).toEqual([1, -2, 32767, -32768]);
    }
    expect(isControlEvent(msgs[1]!) && msgs[1].kind).toBe('GainChange');

    c1.destroy();
    await new Promise((r) => setTimeout(r, 50));
    expect(reader.isConnected).toBe(false);

    // Reconnect: a new client must be accepted.
    const c2 = net.createConnection(PIPE);
    await new Promise((r) => c2.once('connect', r));
    c2.write(pcmMsg(8, [5, 6]));
    const again = await readN(reader, 1);
    expect(isPcmFrame(again[0]!) && again[0].sequenceId).toBe(8);
    c2.destroy();
    await reader.disconnect();
  });

  it('readFrame waits (does not spin) when no client is connected', async () => {
    const reader = new RealPipeReader(PIPE + '-idle');
    await reader.connect();
    const t0 = Date.now();
    expect(await reader.readFrame()).toBeNull();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(80);
    await reader.disconnect();
  });
});
