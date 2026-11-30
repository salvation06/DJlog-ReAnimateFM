#!/usr/bin/env node
import { createMcpServer } from './server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

async function main() {
  console.log('[ReAnimate FM] Starting MCP server...');
  const { server } = await createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.log('[ReAnimate FM] MCP server ready on stdio');
}

main().catch((err) => {
  console.error('[ReAnimate FM] Fatal error:', err);
  process.exit(1);
});
