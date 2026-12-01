import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { runCli } from '../../cli/program.js';
import { renameRepo } from '../../core/analysis/compare.js';
import { createRegistry } from '../../core/commands/index.js';
import type { Model } from '../../core/model/types.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

const work = mkdtempSync(join(tmpdir(), 'structcraft-compare-'));
const base = join(work, 'base', 'layers');
const head = join(work, 'head', 'outro-nome');
cpSync(join(FIXTURES_DIR, 'layers'), base, { recursive: true });
cpSync(join(FIXTURES_DIR, 'layers'), head, { recursive: true });

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

async function run(argv: string[]) {
  let stdout = '';
  const code = await runCli(createRegistry(), argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stdout += t),
    cwd: work,
  });
  return { code, stdout };
}

interface Output {
  passed: boolean;
  newCycles: { message: string; location?: { file: string; line: number } }[];
  newViolations: unknown[];
  fixed: unknown[];
  newDependencies: { from: string; to: string }[];
  newPackages: string[];
  markdown: string;
}

describe('compare (base × PR)', () => {
  it('sem mudanças: nenhuma piora, mesmo com o repo em pasta de outro nome', async () => {
    const { code, stdout } = await run([
      'compare',
      head,
      '--base',
      base,
      '--json',
      '--fail-on',
      'regressions',
    ]);
    expect(code).toBe(0);
    const out = JSON.parse(stdout) as Output;
    expect(out.passed).toBe(true);
    expect(out.newCycles).toEqual([]);
    expect(out.fixed).toEqual([]);
    expect(out.newDependencies).toEqual([]);
    expect(out.markdown).toContain('✅ Nenhuma piora estrutural.');
  });

  it('ciclo que cresce, violação nova, dependência e pacote novos', async () => {
    appendFileSync(
      join(head, 'src/modules/order/dao.ts'),
      "import { router } from './router';\nexport const r = router;\n",
    );
    mkdirSync(join(head, 'src/extra'), { recursive: true });
    writeFileSync(
      join(head, 'src/extra/thing.ts'),
      "import { money } from '../shared/money';\nimport lodash from 'lodash';\nexport const e = money(1) + String(lodash);\n",
    );

    const json = await run(['compare', head, '--base', base, '--json']);
    expect(json.code).toBe(0); // fail-on none
    const out = JSON.parse(json.stdout) as Output;
    expect(out.newCycles).toHaveLength(1);
    expect(out.newCycles[0]?.message).toContain(
      'Ciclo cresceu em outro-nome:src/modules/order: de 3 para 4 itens',
    );
    // aponta para a linha que fechou o ciclo, não para uma aresta antiga
    expect(out.newCycles[0]?.location).toEqual({ file: 'outro-nome:src/modules/order/dao.ts', line: 10 });
    expect(out.fixed).toEqual([]); // o ciclo antigo não conta como resolvido
    expect(out.newViolations).toHaveLength(1);
    expect(out.newDependencies).toEqual([
      expect.objectContaining({ from: 'outro-nome:src/extra', to: 'outro-nome:src/shared' }),
    ]);
    expect(out.newPackages).toEqual(['lodash']);

    const gate = await run(['compare', head, '--base', base, '--fail-on', 'cycles']);
    expect(gate.code).toBe(1);
    expect(gate.stdout).toContain('Falhou');

    const md = await run([
      'compare',
      head,
      '--base',
      base,
      '--format',
      'markdown',
      '--fail-on',
      'cycles',
      '--link-base',
      'https://github.com/dono/repo/blob/abc/',
    ]);
    expect(md.stdout).toMatch(/^<!-- structcraft:pr-report -->/);
    expect(md.stdout).toContain('❌ 1 ciclo novo ou maior, 1 violação nova');
    expect(md.stdout).toContain('| Ciclos | 1 | 1 | 0 |');
    expect(md.stdout).toContain(
      '[src/modules/order/dao.ts:10](https://github.com/dono/repo/blob/abc/src/modules/order/dao.ts#L10)',
    );
    expect(md.stdout).toContain('`src/extra` → `src/shared`');
  });

  it('ciclo que só encolhe não é piora', async () => {
    const shrink = await run(['compare', base, '--base', head, '--json', '--fail-on', 'cycles']);
    expect(shrink.code).toBe(0);
    const out = JSON.parse(shrink.stdout) as Output;
    expect(out.newCycles).toEqual([]);
  });
});

describe('renameRepo', () => {
  it('troca o prefixo em nós, arestas e achados', () => {
    const model: Model = {
      schemaVersion: 1,
      workspace: 'a',
      nodes: [
        { id: '@workspace', kind: 'workspace', name: 'a' },
        { id: 'a', kind: 'repo', name: 'a', parent: '@workspace' },
        { id: 'a:x.ts', kind: 'file', name: 'x.ts', parent: 'a' },
        { id: 'ab:y.ts', kind: 'file', name: 'y.ts', parent: 'a' },
      ],
      edges: [
        {
          from: 'a:x.ts',
          to: 'ab:y.ts',
          kind: 'import',
          weight: 1,
          locations: [{ file: 'a:x.ts', line: 1 }],
        },
      ],
      findings: [{ kind: 'parse-error', severity: 'warning', message: 'm', node: 'a:x.ts' }],
    };
    const out = renameRepo(model, 'a', 'b');
    expect(out.workspace).toBe('b');
    expect(out.nodes.map((n) => n.id)).toEqual(['@workspace', 'b', 'b:x.ts', 'ab:y.ts']);
    expect(out.edges[0]).toMatchObject({
      from: 'b:x.ts',
      to: 'ab:y.ts',
      locations: [{ file: 'b:x.ts', line: 1 }],
    });
    expect(out.findings[0]?.node).toBe('b:x.ts');
  });
});
