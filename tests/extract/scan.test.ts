import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { scanWorkspace } from '../../core/extract/scan.js';
import type { Model } from '../../core/model/types.js';
import { stableStringify } from '../../core/serialize.js';
import { expectGolden, FIXTURES_DIR } from '../helpers/golden.js';

const scan = (fixture: string): Model => scanWorkspace(join(FIXTURES_DIR, fixture)).model;

const edge = (model: Model, from: string, to: string, kind: string) =>
  model.edges.find((e) => e.from === from && e.to === to && e.kind === kind);

const FIXTURES = [
  'minimal-cycle',
  'aliases',
  'modular-di',
  'submodule',
  'angular-basic',
  'layers',
  'workspace',
];

describe('scan: golden por fixture', () => {
  for (const fixture of FIXTURES) {
    it(`${fixture} bate com o golden`, () => {
      expectGolden(`scan/${fixture}.model.json`, stableStringify(scan(fixture)));
    });
  }

  it('é determinístico entre execuções', () => {
    expect(stableStringify(scan('modular-di'))).toBe(stableStringify(scan('modular-di')));
  });
});

describe('scan: modular-di (@Bootstrap / @Component / Router.module)', () => {
  const model = scan('modular-di');
  const id = (p: string) => `modular-di:src/${p}`;

  it('@Component({ injects }) gera arestas di-inject', () => {
    expect(
      edge(model, id('modules/order/controller.ts'), id('modules/order/service.ts'), 'di-inject'),
    ).toBeDefined();
    expect(
      edge(model, id('modules/order/controller.ts'), id('modules/order/pricing.handler.ts'), 'di-inject'),
    ).toBeDefined();
  });

  it('@Bootstrap({ provides }) gera di-provide mesmo com construtor sem tipos', () => {
    const provide = edge(model, id('index.ts'), id('shared/providers/index.ts'), 'di-provide');
    expect(provide?.weight).toBe(2);
  });

  it('@Bootstrap({ imports }) gera module-import e Router.module gera route-child', () => {
    expect(edge(model, id('index.ts'), id('modules/routes.ts'), 'module-import')).toBeDefined();
    expect(edge(model, id('modules/routes.ts'), id('modules/order/router.ts'), 'route-child')).toBeDefined();
  });

  it('resolve o alias @shared/* do tsconfig', () => {
    expect(edge(model, id('modules/order/controller.ts'), id('shared/modular.ts'), 'import')).toBeDefined();
  });
});

describe('scan: aliases', () => {
  const model = scan('aliases');

  it('resolve imports via _moduleAliases mesmo sem entrada em paths', () => {
    expect(
      edge(model, 'aliases:src/services/index.ts', 'aliases:src/providers/logger.ts', 'import'),
    ).toBeDefined();
  });

  it('reporta alias-mismatch nos dois sentidos', () => {
    const messages = model.findings.filter((f) => f.kind === 'alias-mismatch').map((f) => f.message);
    expect(messages.some((m) => m.includes('"@providers"') && m.includes('_moduleAliases'))).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('"@legacy"') && m.startsWith('Alias "@legacy" existe em compilerOptions.paths'),
      ),
    ).toBe(true);
    expect(messages).toHaveLength(2);
  });
});

describe('scan: submodule', () => {
  const model = scan('submodule');
  const serialized = stableStringify(model);

  it('marca a pasta do submodule', () => {
    expect(model.nodes.find((n) => n.id === 'submodule:src/shared')?.kind).toBe('submodule');
    expect(model.nodes.find((n) => n.id === 'submodule:src/shared/index.ts')?.origin).toBe('submodule');
  });

  it('acusa credential-in-config sem vazar o token', () => {
    expect(model.findings.some((f) => f.kind === 'credential-in-config')).toBe(true);
    expect(serialized).not.toContain('FAKE-TOKEN');
    expect(serialized).not.toContain('ci-bot');
  });
});

describe('scan: angular-basic', () => {
  const model = scan('angular-basic');
  const id = (p: string) => `angular-basic:src/app/${p}`;

  it('injeção por construtor tipado vira di-inject', () => {
    expect(
      edge(model, id('orders/orders.component.ts'), id('orders/orders.service.ts'), 'di-inject'),
    ).toBeDefined();
  });

  it('NgModule declarations vira module-import e loadChildren vira route-child', () => {
    expect(
      edge(model, id('orders/orders.module.ts'), id('orders/orders.component.ts'), 'module-import'),
    ).toBeDefined();
    expect(edge(model, id('app.routes.ts'), id('orders/orders.module.ts'), 'route-child')).toBeDefined();
    expect(edge(model, id('app.routes.ts'), id('orders/orders.module.ts'), 'dynamic-import')).toBeUndefined();
  });
});

describe('scan: workspace multi-repo', () => {
  const model = scan('workspace');

  it('liga pacote interno ao repo do workspace, atravessando o barril', () => {
    expect(edge(model, 'web:src/page.ts', 'core:src/format.ts', 'import')).toBeDefined();
  });

  it('pacotes de terceiros e builtins viram nós externos', () => {
    expect(model.nodes.find((n) => n.id === 'npm:lodash')?.origin).toBe('third-party');
    expect(model.nodes.find((n) => n.id === 'npm:node:fs')?.external).toBe(true);
  });
});

describe('scan: layers (import type)', () => {
  it('marca import type como type-only', () => {
    const model = scan('layers');
    expect(
      edge(model, 'layers:src/modules/order/types.ts', 'layers:src/modules/order/service.ts', 'type-only'),
    ).toBeDefined();
  });
});
