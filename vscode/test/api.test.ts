import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import type { AnalysisResult } from '../src/analysis.js';
import { analyze } from '../src/analysis.js';
import { handleApi, isApiRequest, mcpConfig, workspaceDir } from '../src/api.js';
import { fixture } from './helpers.js';

describe('rotas /api da interface', () => {
  let result: AnalysisResult;
  const opened: [string, number][] = [];
  let rescans = 0;
  const host = {
    current: () => result,
    rescan: () => {
      rescans++;
      return Promise.resolve(result);
    },
    openFile: (path: string, line: number) => {
      opened.push([path, line]);
      return Promise.resolve();
    },
  };

  beforeAll(async () => {
    result = await analyze(fixture('layers'));
  });

  it('valida a forma das mensagens', () => {
    expect(isApiRequest({ type: 'structcraft:request', id: 1, method: 'GET', path: '/api/payload' })).toBe(
      true,
    );
    expect(isApiRequest({ type: 'structcraft:request', id: '1', method: 'GET', path: '/x' })).toBe(false);
    expect(isApiRequest({ type: 'structcraft:request', id: 1, method: 'GET', path: '/x', body: 3 })).toBe(
      false,
    );
    expect(isApiRequest(null)).toBe(false);
  });

  it('devolve o modelo e reanalisa', async () => {
    const payload = await handleApi({ method: 'GET', path: '/api/payload' }, host);
    expect(payload.status).toBe(200);
    expect(JSON.parse(payload.body ?? '')).toMatchObject({ mode: 'live', model: { workspace: 'layers' } });
    const again = await handleApi({ method: 'POST', path: '/api/rescan' }, host);
    expect(again.status).toBe(200);
    expect(rescans).toBe(1);
  });

  it('abre arquivo:linha só dentro do repo', async () => {
    const ok = await handleApi(
      {
        method: 'POST',
        path: '/api/open',
        body: JSON.stringify({ file: 'layers:src/shared/money.ts', line: 7 }),
      },
      host,
    );
    expect(ok.status).toBe(204);
    expect(opened).toEqual([[join(fixture('layers'), 'src', 'shared', 'money.ts'), 7]]);

    const bad = await handleApi(
      { method: 'POST', path: '/api/open', body: JSON.stringify({ file: 'layers:../../package.json' }) },
      host,
    );
    expect(bad.status).toBe(400);
    expect(opened).toHaveLength(1);

    const broken = await handleApi({ method: 'POST', path: '/api/open', body: '{' }, host);
    expect(broken.status).toBe(500);
  });

  it('gera a configuração do MCP com o pacote do npm', async () => {
    const res = await handleApi({ method: 'GET', path: '/api/mcp-config' }, host);
    const config = JSON.parse(res.body ?? '') as ReturnType<typeof mcpConfig>;
    expect(config.command).toBe('npx');
    expect(config.args).toEqual(['-y', 'structcraft', 'mcp', fixture('layers')]);
    expect(config.claudeCode).toContain('claude mcp add structcraft -- "npx" "-y" "structcraft" "mcp"');
    expect(workspaceDir(join(fixture('layers'), 'structcraft.yml'))).toBe(fixture('layers'));
  });

  it('responde 404 para rota desconhecida', async () => {
    expect((await handleApi({ method: 'GET', path: '/api/nada' }, host)).status).toBe(404);
  });
});
