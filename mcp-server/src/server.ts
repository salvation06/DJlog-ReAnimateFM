import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createServices } from './process/ServiceFactory.js';
import { handleStart } from './handlers/start.js';
import { handleStop } from './handlers/stop.js';
import { handleStatus } from './handlers/status.js';
import { handleList } from './handlers/list.js';
import { handleDownload } from './handlers/download.js';

export async function createMcpServer() {
  const services = createServices();
  const { pipeline, store, adapter } = services;

  const server = new McpServer({
    name: 'reanimatefm',
    version: '1.0.0',
  });

  server.tool(
    'reanimatefm/start',
    'Start capturing from the Behringer mixer and begin AI music generation',
    {},
    async () => {
      const result = await handleStart(pipeline, store, adapter);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/stop',
    'Stop capturing and finish any in-flight generation',
    {},
    async () => {
      const result = await handleStop(pipeline, adapter);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/status',
    'Get the current status of a generation job',
    { jobId: z.string().describe('The job ID returned by reanimatefm/start') },
    async ({ jobId }) => {
      const result = handleStatus(store, jobId);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/list',
    'List all completed generation artifacts',
    { limit: z.number().optional().describe('Max results (default 20)') },
    async ({ limit }) => {
      const result = handleList(store, limit);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    'reanimatefm/download',
    'Download a completed MP3 as base64',
    { jobId: z.string().describe('The job ID of a ready artifact') },
    async ({ jobId }) => {
      const result = await handleDownload(store, jobId);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  return { server, services };
}
