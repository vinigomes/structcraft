import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';

import { createRegistry } from '../../core/commands/index.js';
import { createMcpServer, toolName } from '../../mcp/server.js';

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function connect() {
  const registry = createRegistry();
  const server = createMcpServer(registry, '/tmp');
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanup = async () => {
    await client.close();
    await server.close();
  };
  return { client, registry };
}

describe('servidor MCP', () => {
  it('expõe uma tool por comando do registro', async () => {
    const { client, registry } = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(registry.list().map((c) => toolName(c.name)));
    expect(names).toContain('structcraft_version');
  });

  it('chama uma tool e devolve o mesmo resultado do registro', async () => {
    const { client, registry } = await connect();
    const result = await client.callTool({ name: 'structcraft_version', arguments: {} });
    const expected = await registry.invoke('version', {}, { cwd: '/tmp' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(expected);
  });
});

describe('servidor MCP: regras de arquitetura', () => {
  it('structcraft_rules_check devolve violações com severidade e não falha a chamada', async () => {
    const { join } = await import('node:path');
    const { FIXTURES_DIR } = await import('../helpers/golden.js');
    const { client } = await connect();
    const result = await client.callTool({
      name: 'structcraft_rules_check',
      arguments: { path: join(FIXTURES_DIR, 'rules-graph') },
    });
    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as {
      passed: boolean;
      errors: number;
      warnings: number;
      violations: { rule: string; severity: string }[];
    };
    expect(out.passed).toBe(false);
    expect([out.errors, out.warnings]).toEqual([3, 1]);
    expect(out.violations.map((v) => v.rule)).toContain('no-cycles:dominio-sem-ciclos');
  });
});
