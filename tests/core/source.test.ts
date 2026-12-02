import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createRegistry } from '../../core/commands/index.js';
import { scanWorkspace } from '../../core/extract/scan.js';
import { stableStringify } from '../../core/serialize.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

/**
 * Comandos sobre uma análise guardada (ctx.source) dão a mesma saída que varrendo o disco.
 * É o que permite ao modo online apagar o clone logo depois da varredura.
 */
const registry = createRegistry();
const COMMANDS = ['cycles', 'levels', 'excess', 'rules-check', 'tree', 'matrix', 'check'];

describe('comandos sobre análise guardada', () => {
  for (const fixture of ['layers', 'minimal-cycle', 'workspace', 'rules-graph']) {
    it(`${fixture}: mesma saída sem tocar no disco`, async () => {
      const dir = join(FIXTURES_DIR, fixture);
      const { model, workspace } = scanWorkspace(dir);
      // cwd e path inexistentes: se algum comando ler o disco, falha
      const ctx = { cwd: '/nao/existe', source: { model, config: workspace.config } };
      for (const name of COMMANDS) {
        const fromDisk = await registry.invoke(name, { path: dir }, { cwd: dir });
        const fromSource = await registry.invoke(name, {}, ctx);
        expect(stableStringify(fromSource), `${fixture} ${name}`).toBe(stableStringify(fromDisk));
      }
      const scanDisk = (await registry.invoke('scan', { path: dir, save: false }, { cwd: dir })) as {
        repos: string[];
      };
      const scanSource = (await registry.invoke('scan', {}, ctx)) as { repos: string[] };
      expect({ ...scanSource, repos: [...scanSource.repos].sort() }).toEqual({
        ...scanDisk,
        repos: [...scanDisk.repos].sort(),
      });
    });
  }

  it('check usa o baseline que veio com a análise', async () => {
    const dir = join(FIXTURES_DIR, 'minimal-cycle');
    const { model, workspace } = scanWorkspace(dir);
    const source = { model, config: workspace.config };
    const before = (await registry.invoke('check', {}, { cwd: '/nao/existe', source })) as {
      passed: boolean;
      baselineFound: boolean;
      regressions: { key: string; message: string }[];
    };
    expect(before.baselineFound).toBe(false);
    expect(before.passed).toBe(false);
    const baseline = {
      schemaVersion: 1 as const,
      entries: before.regressions.map((r) => ({ key: r.key, message: r.message })),
    };
    const after = (await registry.invoke(
      'check',
      {},
      { cwd: '/nao/existe', source: { ...source, baseline } },
    )) as { passed: boolean; baselineFound: boolean };
    expect(after).toMatchObject({ passed: true, baselineFound: true });
  });
});
