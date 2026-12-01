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
  const { pipeline, store, adapter } = services;

  const mcpServer = new McpServer({ name: 'reanimatefm', version: '1.0.0' });
  const server = mcpServer as unknown as LooseMcpServer;

  server.tool(
    'reanimatefm/start',
    'Start capturing from the Behringer mixer and begin AI music generation',
    {},
    async () => {
      const result = await handleStart(pipeline, store, adapter);
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/stop',
    'Stop capturing and finish any in-flight generation',
    {},
    async () => {
      const result = await handleStop(pipeline, adapter);
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/status',
    'Get the current status of a generation job',
    { jobId: z.string() },
    async (args: { jobId: string }) => {
      const result = handleStatus(store, args.jobId);
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/list',
    'List all completed generation artifacts',
    { limit: z.number().optional() },
    async (args: { limit?: number }) => {
      const result = handleList(store, args.limit);
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/download',
    'Download a completed MP3 as base64',
    { jobId: z.string() },
    async (args: { jobId: string }) => {
      const result = await handleDownload(store, args.jobId);
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    },
  );

  return { server: mcpServer, services };
}
