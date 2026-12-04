#!/usr/bin/env node
import { createMcpServer } from './server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

// stdout is the MCP JSON-RPC channel: all logging in this process goes to stderr.

async function main() {
  console.error('[ReAnimate FM] Starting MCP server...');
  const { server, services } = await createMcpServer();
  await services.startBackground();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[ReAnimate FM] MCP server ready on stdio');

  let shuttingDown = false;
  const shutdown = async (why: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`[ReAnimate FM] Shutting down (${why})`);
    await services.shutdown();
    process.exit(0);
  };
  process.stdin.on('end', () => void shutdown('stdin closed'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[ReAnimate FM] Fatal error:', err);
  process.exit(1);
});
