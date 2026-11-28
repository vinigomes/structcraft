import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { compareWithBaseline, structuralFindings, toBaseline } from '../../core/analysis/findings.js';
import { Hierarchy } from '../../core/analysis/hierarchy.js';
import { applyActions, summarize } from '../../core/analysis/simulate.js';
import { scanWorkspace } from '../../core/extract/scan.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

const { model, workspace } = scanWorkspace(join(FIXTURES_DIR, 'layers'));
const config = workspace.config;

describe('simulação', () => {
  it('cortar a dependência sugerida remove o ciclo', () => {
    const before = summarize(model, config);
    const { model: after, results } = applyActions(model, [
      { type: 'cut', from: 'layers:src/modules/order/dao.ts', to: 'layers:src/modules/order/controller.ts' },
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(before.cycles).toBe(1);
    expect(summarize(after, config).cycles).toBe(0);
  });

  it('mover uma pasta remapeia nós, arestas e localizações', () => {
    const { model: after } = applyActions(model, [
      { type: 'move', node: 'layers:src/modules/billing', to: 'layers:src/features' },
    ]);
    const ids = after.nodes.map((n) => n.id);
    expect(ids).toContain('layers:src/features/billing/service.ts');
    expect(ids).not.toContain('layers:src/modules/billing/service.ts');
    const edge = after.edges.find((e) => e.from === 'layers:src/features/billing/service.ts');
    expect(edge?.locations[0]?.file).toBe('layers:src/features/billing/service.ts');
    // saiu de src/modules → a regra de isolamento de módulos não se aplica mais
    expect(summarize(after, config).violations).toBe(summarize(model, config).violations - 1);
  });

  it('renomear e mesclar funcionam e o modelo original fica intacto', () => {
    const snapshot = JSON.stringify(model);
    const { model: after, results } = applyActions(model, [
      { type: 'rename', node: 'layers:src/shared', name: 'common' },
      { type: 'merge', node: 'layers:src/common', into: 'layers:src/modules/billing' },
      { type: 'merge', node: 'layers:src/modules/billing', into: 'layers:src/modules/order' },
    ]);
    // o 3º merge colide (billing/service.ts × order/service.ts) e é recusado
    expect(results.map((r) => r.ok)).toEqual([true, true, false]);
    expect(results[2]?.error).toContain('Já existe');
    expect(after.nodes.some((n) => n.id === 'layers:src/modules/billing/money.ts')).toBe(true);
    expect(after.nodes.some((n) => n.id === 'layers:src/common')).toBe(false);
    expect(JSON.stringify(model)).toBe(snapshot);
  });

  it('extrair arquivos cria a pasta e move os arquivos', () => {
    const { model: after } = applyActions(model, [
      {
        type: 'extract',
        nodes: ['layers:src/modules/order/dao.ts', 'layers:src/modules/order/types.ts'],
        to: 'layers:src/modules/order/data',
      },
    ]);
    expect(after.nodes.find((n) => n.id === 'layers:src/modules/order/data')?.kind).toBe('folder');
    expect(after.nodes.some((n) => n.id === 'layers:src/modules/order/data/dao.ts')).toBe(true);
  });

  it('ações inválidas são registradas e não interrompem as demais', () => {
    const { results } = applyActions(model, [
      { type: 'rename', node: 'layers:nao-existe', name: 'x' },
      { type: 'move', node: 'layers:src/modules', to: 'layers:src/modules/order' },
      { type: 'rename', node: 'layers:src/shared', name: 'a/b' },
      { type: 'rename', node: 'layers:src/shared', name: 'common' },
    ]);
    expect(results.map((r) => r.ok)).toEqual([false, false, false, true]);
  });
});

describe('baseline', () => {
  it('sem mudanças não há regressão; nova violação é regressão', () => {
    const h = new Hierarchy(model);
    const baseline = toBaseline(structuralFindings(h, config));
    expect(compareWithBaseline(structuralFindings(h, config), baseline).regressions).toEqual([]);

    const { model: worse } = applyActions(model, []);
    worse.edges.push({
      from: 'layers:src/modules/order/dao.ts',
      to: 'layers:src/modules/order/router.ts',
      kind: 'import',
      weight: 1,
      locations: [{ file: 'layers:src/modules/order/dao.ts', line: 9 }],
    });
    const cmp = compareWithBaseline(structuralFindings(new Hierarchy(worse), config), baseline);
    expect(cmp.regressions.some((r) => r.kind === 'rule-violation' && r.message.includes('"entrada"'))).toBe(
      true,
    );
  });

  it('resolver um achado aparece em fixed', () => {
    const baseline = toBaseline(structuralFindings(new Hierarchy(model), config));
    const { model: better } = applyActions(model, [
      { type: 'cut', from: 'layers:src/shared/money.ts', to: 'layers:src/modules/order/service.ts' },
    ]);
    const cmp = compareWithBaseline(structuralFindings(new Hierarchy(better), config), baseline);
    expect(cmp.regressions).toEqual([]);
    expect(cmp.fixed.map((f) => f.key)).toEqual([
      'rule:forbid:1:layers:src/shared/money.ts>layers:src/modules/order/service.ts',
    ]);
  });
});
