import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { aggregateChildren, aggregateVisible } from '../../core/analysis/aggregate.js';
import { allCycles, feedbackOrder, stronglyConnected } from '../../core/analysis/cycles.js';
import { computeExcess } from '../../core/analysis/excess.js';
import { matchGlob } from '../../core/analysis/glob.js';
import { Hierarchy } from '../../core/analysis/hierarchy.js';
import { levelize } from '../../core/analysis/levels.js';
import { checkRules, effectiveRules } from '../../core/analysis/rules.js';
import { scanWorkspace } from '../../core/extract/scan.js';
import type { Model, ModelEdge } from '../../core/model/types.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

/** Modelo sintético: pasta p com arquivos a..e e arestas dadas. */
function syntheticModel(edges: [string, string, number?, ModelEdge['kind']?][]): Model {
  const files = [...new Set(edges.flatMap(([a, b]) => [a, b]))].sort();
  return {
    schemaVersion: 1,
    workspace: 'w',
    nodes: [
      { id: '@workspace', kind: 'workspace', name: 'w' },
      { id: 'r', kind: 'repo', name: 'r', parent: '@workspace' },
      { id: 'r:p', kind: 'folder', name: 'p', parent: 'r' },
      ...files.map((f) => ({ id: `r:p/${f}`, kind: 'file' as const, name: f, parent: 'r:p' })),
    ],
    edges: edges.map(([a, b, w, kind]) => ({
      from: `r:p/${a}`,
      to: `r:p/${b}`,
      kind: kind ?? 'import',
      weight: w ?? 1,
      locations: [],
    })),
    findings: [],
  };
}

describe('glob', () => {
  it('casa **, * e chaves', () => {
    expect(matchGlob('src/modules/order/router.ts', '**/router.ts')).toBe(true);
    expect(matchGlob('router.ts', '**/router.ts')).toBe(true);
    expect(matchGlob('src/a/b/c.ts', 'src/*/c.ts')).toBe(false);
    expect(matchGlob('src/a/c.ts', 'src/*/c.ts')).toBe(true);
    expect(matchGlob('src/x.dao.ts', 'src/*.{dao,schema}.ts')).toBe(true);
    expect(matchGlob('src/modules/a/b.ts', 'src/modules/**')).toBe(true);
  });
});

describe('stronglyConnected (Tarjan)', () => {
  it('encontra componentes e lida com grafos sem ciclo', () => {
    const adj = new Map([
      ['a', ['b']],
      ['b', ['c']],
      ['c', ['a', 'd']],
      ['d', []],
    ]);
    expect(stronglyConnected(['a', 'b', 'c', 'd'], adj)).toEqual([['a', 'b', 'c'], ['d']]);
  });

  it('não estoura a pilha em cadeias longas', () => {
    const n = 20000;
    const nodes = Array.from({ length: n }, (_, i) => `n${i}`);
    const adj = new Map(nodes.map((id, i) => [id, i + 1 < n ? [`n${i + 1}`] : ['n0']]));
    expect(stronglyConnected(nodes, adj)).toHaveLength(1);
  });
});

describe('ciclos e corte sugerido', () => {
  it('sugere cortar a aresta mais leve do ciclo', () => {
    const h = new Hierarchy(
      syntheticModel([
        ['a', 'b', 5],
        ['b', 'c', 5],
        ['c', 'a', 1],
      ]),
    );
    const [cycle] = allCycles(h);
    expect(cycle?.members).toEqual(['r:p/a', 'r:p/b', 'r:p/c']);
    expect(cycle?.cut.map((e) => [e.from, e.to])).toEqual([['r:p/c', 'r:p/a']]);
  });

  it('ignora type-only quando pedido', () => {
    const h = new Hierarchy(
      syntheticModel([
        ['a', 'b'],
        ['b', 'a', 1, 'type-only'],
      ]),
    );
    expect(allCycles(h, { includeTypeOnly: false })).toHaveLength(0);
    expect(allCycles(h)).toHaveLength(1);
  });

  it('feedbackOrder respeita um DAG', () => {
    const agg = aggregateChildren(
      new Hierarchy(
        syntheticModel([
          ['a', 'b'],
          ['b', 'c'],
        ]),
      ),
      'r:p',
    );
    expect(feedbackOrder(agg.nodes, agg.edges)).toEqual(['r:p/a', 'r:p/b', 'r:p/c']);
  });

  it('detecta ciclos em níveis superiores (entre pastas)', () => {
    const model = scanWorkspace(join(FIXTURES_DIR, 'layers')).model;
    const cycles = allCycles(new Hierarchy(model), { includeTypeOnly: false });
    expect(cycles.map((c) => c.parent)).toEqual(['layers:src/modules/order']);
  });
});

describe('levelize', () => {
  it('base no nível 0, consumidores acima; ciclo compartilha nível', () => {
    const h = new Hierarchy(
      syntheticModel([
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'b'],
        ['b', 'd'],
      ]),
    );
    const levels = levelize(aggregateChildren(h, 'r:p'));
    const byNode = Object.fromEntries(levels.map((l) => [l.node, l.level]));
    expect(byNode).toEqual({ 'r:p/a': 2, 'r:p/b': 1, 'r:p/c': 1, 'r:p/d': 0 });
    expect(levels[0]?.node).toBe('r:p/a');
  });
});

describe('aggregateVisible', () => {
  it('soma pesos e guarda as arestas de origem', () => {
    const h = new Hierarchy(
      syntheticModel([
        ['a', 'b', 2],
        ['a', 'b', 3, 'type-only'],
      ]),
    );
    const agg = aggregateVisible(h, ['r:p/a', 'r:p/b']);
    expect(agg.edges).toHaveLength(1);
    expect(agg.edges[0]?.weight).toBe(5);
    expect(agg.edges[0]?.kinds).toEqual(['import', 'type-only']);
    expect(agg.edges[0]?.edgeIndexes).toEqual([0, 1]);
  });
});

describe('excesso', () => {
  it('pontua emaranhado e largura', () => {
    const h = new Hierarchy(
      syntheticModel([
        ['a', 'b'],
        ['b', 'a'],
        ['c', 'd'],
      ]),
    );
    const p = computeExcess(h, { width: 2 }).find((e) => e.node === 'r:p');
    expect(p?.width).toBe(4);
    expect(p?.parts.width).toBe(2);
    expect(p?.tangleRatio).toBe(0.67);
    expect(p?.parts.tangle).toBe(2);
    expect(p?.excess).toBe(4);
  });
});

describe('regras', () => {
  it('encontra as violações esperadas no fixture layers', () => {
    const { model, workspace } = scanWorkspace(join(FIXTURES_DIR, 'layers'));
    const violations = checkRules(new Hierarchy(model), effectiveRules(workspace.config));
    expect(violations.map((v) => [v.rule, v.from.split(':')[1], v.to.split(':')[1]])).toEqual([
      ['forbid:0', 'src/modules/billing/service.ts', 'src/modules/order/service.ts'],
      ['layer:dados>controle', 'src/modules/order/dao.ts', 'src/modules/order/controller.ts'],
      ['forbid:1', 'src/shared/money.ts', 'src/modules/order/service.ts'],
    ]);
  });

  it('modo estrito acusa pulo de camada', () => {
    const { model, workspace } = scanWorkspace(join(FIXTURES_DIR, 'layers'));
    const rules = { ...effectiveRules(workspace.config), strict: true };
    const skips = checkRules(new Hierarchy(model), rules).filter((v) => v.rule.startsWith('layer-skip'));
    expect(skips).toEqual([]);
  });
});
