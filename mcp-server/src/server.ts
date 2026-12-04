import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createServices } from './process/ServiceFactory.js';
import { handleStart } from './handlers/start.js';
import { handleStop } from './handlers/stop.js';
import { handleStatus } from './handlers/status.js';
import { handleList } from './handlers/list.js';
import { handleDownload } from './handlers/download.js';

// The MCP SDK's tool() has 6 overloads with deeply-nested generic constraints
// that exceed TypeScript's instantiation depth limit (TS2589) when called normally.
// We cast server to a loose interface to bypass overload resolution while keeping
// full runtime correctness. All tool schemas and callbacks are typed at the call site.
interface LooseMcpServer {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tool(name: string, description: string, schema: Record<string, any>, cb: (args: any) => Promise<any>): void;
  connect(transport: unknown): Promise<void>;
}

export async function createMcpServer() {
  const services = createServices();
  const { pipeline, store } = services;

  const mcpServer = new McpServer({ name: 'reanimatefm', version: '1.1.0' });
  const server = mcpServer as unknown as LooseMcpServer;
  const text = (result: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] });

  // Tool names use '_' — MCP clients reject '/' in tool names.
  server.tool(
    'reanimatefm_start',
    'Capture a loop (default 16 s, cut to whole bars) of live audio from the mixer (or the simulate signal), generate an AI layer from it, and mix that layer OVER the original into a song (default 60 s) plus WAV stems. Returns a jobId immediately.',
    {},
    async () => text(await handleStart(pipeline)),
  );

  server.tool(
    'reanimatefm_stop',
    'Cancel the in-flight capture or generation',
    {},
    async () => text(await handleStop(pipeline)),
  );

  server.tool(
    'reanimatefm_status',
    'Get the status of a generation job (omit jobId for the most recent job)',
    { jobId: z.string().optional() },
    async (args: { jobId?: string }) => text(handleStatus(store, args.jobId)),
  );

  server.tool(
    'reanimatefm_list',
    'List generation jobs and their MP3 artifacts, newest first',
    { limit: z.number().int().positive().max(100).optional() },
    async (args: { limit?: number }) => text(handleList(store, args.limit)),
  );

  server.tool(
    'reanimatefm_download',
    'Download a completed MP3 as base64',
    { jobId: z.string() },
    async (args: { jobId: string }) => text(await handleDownload(store, args.jobId)),
  );

  server.tool(
    'reanimatefm_live',
    'Current live analysis of the input signal (level, tempo, pitch, EQ bands, capture connection)',
    {},
    async () => {
      const { waveform: _w, ...frame } = services.visualizer.latestFrame();
      return text(frame);
    },
  );

  return { server: mcpServer, services };
}
