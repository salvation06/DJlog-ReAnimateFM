export type RunMode = 'real' | 'simulate';

export interface Config {
  mode: RunMode;
  pipePath: string;
  aceStepBaseUrl: string;
  aceStepStartCmd: string;
  outputDir: string;
  mcpPort: number;
  visualizerPort: number;
  frameBufferSeconds: number;
  sampleRate: number;
}

function getMode(): RunMode {
  return process.env['REANIMATEFM_MODE'] === 'simulate' ? 'simulate' : 'real';
}

export function loadConfig(): Config {
  return {
    mode: getMode(),
    pipePath: process.env['REANIMATEFM_PIPE'] ?? '\\\\.\\pipe\\reanimatefm',
    aceStepBaseUrl: process.env['ACESTEP_URL'] ?? 'http://localhost:8001',
    aceStepStartCmd: process.env['ACESTEP_CMD'] ?? 'uv run acestep-api',
    outputDir: process.env['OUTPUT_DIR'] ?? './output/artifacts',
    mcpPort: parseInt(process.env['MCP_PORT'] ?? '3721', 10),
    visualizerPort: parseInt(process.env['VIZ_PORT'] ?? '3722', 10),
    frameBufferSeconds: 4,
    sampleRate: 48000,
  };
}
