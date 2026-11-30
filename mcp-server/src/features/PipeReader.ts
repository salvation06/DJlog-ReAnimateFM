import type { PcmFrame, ControlEvent } from '../types/audio.js';

export type PipeMessage = PcmFrame | ControlEvent;

export interface PipeReader {
  connect(): Promise<void>;
  readFrame(): Promise<PipeMessage | null>;
  disconnect(): Promise<void>;
  readonly isConnected: boolean;
}

export function isPcmFrame(msg: PipeMessage): msg is PcmFrame {
  return 'samples' in msg;
}

export function isControlEvent(msg: PipeMessage): msg is ControlEvent {
  return 'kind' in msg;
}
