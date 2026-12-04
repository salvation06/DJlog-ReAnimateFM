#!/usr/bin/env node
/**
 * Standalone mode (no MCP client): runs the audio monitor and the visualizer
 * feed so the Rust dashboard can be driven by its own Generate/Stop buttons
 * (POST /control/start|stop). `--generate` kicks off one job at startup.
 */
import { createServices } from './process/ServiceFactory.js';

async function main() {
  const services = createServices();
  await services.startBackground();
  console.error(`[ReAnimate FM] Standalone server up — visualizer feed on http://127.0.0.1:${services.config.visualizerPort}`);
  if (process.argv.includes('--generate')) {
    const a = await services.pipeline.requestGeneration();
    console.error(`[ReAnimate FM] Job ${a.jobId} started`);
  }
  const shutdown = async () => { await services.shutdown(); process.exit(0); };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[ReAnimate FM] Fatal error:', err);
  process.exit(1);
});
