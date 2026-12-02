import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';

import { createRegistry } from '../../core/commands/index.js';
import type { RemoteAnalyzer } from '../../core/remote/github.js';
import { createRemoteMcpServer } from '../../mcp/remote.js';
import { createMcpServer } from '../../mcp/server.js';

const root = join(import.meta.dirname, '..', '..');
const json = (rel: string) => JSON.parse(readFileSync(join(root, rel), 'utf8')) as Record<string, unknown>;

const pkg = json('package.json') as { version: string; mcpName: string };
const serverJson = json('server.json') as {
  name: string;
  version: string;
  description: string;
  packages: { identifier: string; version: string; packageArguments: { value?: string }[] }[];
  remotes: { type: string; url: string }[];
};
const manifest = json('integrations/claude-desktop/manifest.json') as {
  version: string;
  server: { entry_point: string; mcp_config: { args: string[] } };
  user_config: Record<string, { type: string; required?: boolean }>;
};
const plugin = json('integrations/claude-code/.claude-plugin/plugin.json') as {
  name: string;
  version: string;
};
const directoryPlugin = json('integrations/claude-directory/.claude-plugin/plugin.json') as {
  name: string;
  version: string;
};
const marketplace = json('.claude-plugin/marketplace.json') as {
  name: string;
  plugins: { name: string; source: string }[];
};
const pluginMcp = json('integrations/claude-code/.mcp.json') as {
  mcpServers: Record<string, { command: string; args: string[] }>;
};

describe('integrações de IA', () => {
  it('mantém a versão do package.json em todos os manifestos (npm version roda o sync)', () => {
    expect(serverJson.version).toBe(pkg.version);
    expect(serverJson.packages[0]?.version).toBe(pkg.version);
    expect(manifest.version).toBe(pkg.version);
    expect(plugin.version).toBe(pkg.version);
    expect(directoryPlugin.version).toBe(pkg.version);
  });

  it('server.json bate com o pacote npm e o MCP online', () => {
    expect(serverJson.name).toBe(pkg.mcpName);
    expect(serverJson.description.length).toBeLessThanOrEqual(100);
    expect(serverJson.packages[0]?.identifier).toBe('structcraft');
    expect(serverJson.packages[0]?.packageArguments[0]?.value).toBe('mcp');
    expect(serverJson.remotes).toEqual([
      { type: 'streamable-http', url: 'https://structcraft.onrender.com/mcp' },
    ]);
  });

  it('plugin do Claude Code sobe o servidor local pelo npx, na versão do pacote', () => {
    expect(marketplace.plugins).toEqual([
      expect.objectContaining({ name: plugin.name, source: './integrations/claude-code' }),
    ]);
    expect(pluginMcp.mcpServers['structcraft']).toEqual({
      command: 'npx',
      args: ['-y', `structcraft@${pkg.version}`, 'mcp'],
    });
  });

  it('plugin do diretório do Claude traz só a skill e o comando, sem servidor MCP embutido', () => {
    const dir = join(root, 'integrations/claude-directory');
    expect(directoryPlugin.name).toBe(plugin.name);
    expect(existsSync(join(dir, '.mcp.json'))).toBe(false);
    expect(existsSync(join(dir, 'hooks'))).toBe(false);
    expect(Object.keys(directoryPlugin)).not.toContain('network');
    expect(existsSync(join(dir, 'skills/structcraft/SKILL.md'))).toBe(true);
    expect(existsSync(join(dir, 'commands/revisar-arquitetura.md'))).toBe(true);
  });

  it('extensão do Claude Desktop pede a pasta e a passa ao servidor', () => {
    expect(manifest.user_config['workspace']).toMatchObject({ type: 'directory', required: true });
    expect(manifest.server.mcp_config.args).toEqual([
      `\${__dirname}/${manifest.server.entry_point}`,
      '${user_config.workspace}',
    ]);
  });
});

async function listTools(server: McpServer) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  const { tools } = await client.listTools();
  await client.close();
  await server.close();
  return tools;
}

describe('anotações das tools', () => {
  it('local: só scan, report e baseline-save gravam arquivos', async () => {
    const tools = await listTools(createMcpServer(createRegistry(), '/tmp'));
    const writing = tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name);
    expect(writing.sort()).toEqual(['structcraft_baseline_save', 'structcraft_report', 'structcraft_scan']);
    for (const t of tools) expect(t.annotations?.destructiveHint).toBe(false);
  });

  it('online: todas são somente leitura (o ChatGPT não pede confirmação a cada chamada)', async () => {
    const tools = await listTools(
      createRemoteMcpServer({
        registry: createRegistry(),
        analyzer: {} as RemoteAnalyzer,
        publicUrl: 'https://exemplo.test',
      }),
    );
    expect(tools.length).toBeGreaterThan(0);
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  });
});
