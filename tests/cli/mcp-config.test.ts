import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runCli } from '../../cli/program.js';
import { createRegistry } from '../../core/commands/index.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

describe('mcp-config', () => {
  it('gera configuração com node, entrada do CLI, subcomando mcp e workspace absoluto', async () => {
    let out = '';
    const code = await runCli(createRegistry(), ['mcp-config', join(FIXTURES_DIR, 'layers'), '--json'], {
      stdout: (t) => (out += t),
      stderr: () => undefined,
      cwd: '/',
    });
    expect(code).toBe(0);
    const cfg = JSON.parse(out) as {
      command: string;
      args: string[];
      desktopConfig: string;
      claudeCode: string;
    };
    expect(cfg.command).toBe(process.execPath);
    expect(cfg.args[1]).toBe('mcp');
    expect(cfg.args[2]).toBe(join(FIXTURES_DIR, 'layers'));
    expect(cfg.args[0]).toMatch(/main\.(js|mjs)$/);
    const desktop = JSON.parse(cfg.desktopConfig) as { mcpServers: Record<string, { args: string[] }> };
    expect(desktop.mcpServers['structcraft']?.args).toEqual(cfg.args);
    expect(cfg.claudeCode.startsWith('claude mcp add structcraft -- ')).toBe(true);
  });
});

describe('structcraft mcp (CLI compilado)', () => {
  it('responde ao handshake MCP e lista as tools', () => {
    const entry = join(import.meta.dirname, '..', '..', 'dist', 'cli', 'main.js');
    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ];
    const result = spawnSync(process.execPath, [entry, 'mcp', join(FIXTURES_DIR, 'layers')], {
      input: `${messages.map((m) => JSON.stringify(m)).join('\n')}\n`,
      encoding: 'utf8',
      timeout: 20000,
    });
    if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') return;
    const lines = result.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { id?: number; result?: { tools?: { name: string }[] } });
    const tools = lines.find((l) => l.id === 2)?.result?.tools?.map((t) => t.name) ?? [];
    expect(tools).toContain('structcraft_cycles');
    expect(tools).toContain('structcraft_mcp_config');
  });
});
