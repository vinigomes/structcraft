import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runCli } from '../../cli/program.js';
import { createRegistry } from '../../core/commands/index.js';
import { expectGolden } from '../helpers/golden.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..');

async function run(argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(createRegistry(), argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    cwd: REPO_ROOT,
  });
  return { code, stdout, stderr };
}

/** [golden, argv, código de saída esperado (padrão 0)] */
const CASES: [string, string[], number?][] = [
  ['scan-workspace', ['scan', 'fixtures/workspace', '--no-save', '--json']],
  ['tree-modular-di', ['tree', 'fixtures/modular-di', '--json']],
  [
    'deps-order',
    ['deps', 'fixtures/modular-di', '--node', 'modular-di:src/modules/order', '--level', 'folder', '--json'],
  ],
  ['matrix-layers-order', ['matrix', 'fixtures/layers', '--node', 'layers:src/modules/order', '--json']],
  ['cycles-minimal', ['cycles', 'fixtures/minimal-cycle', '--json']],
  ['levels-layers-order', ['levels', 'fixtures/layers', '--node', 'layers:src/modules/order', '--json']],
  ['excess-minimal', ['excess', 'fixtures/minimal-cycle', '--json']],
  ['rules-layers', ['rules-check', 'fixtures/layers', '--json'], 1],
  ['rules-graph', ['rules-check', 'fixtures/rules-graph', '--json'], 1],
];

describe('comandos sobre fixtures (golden)', () => {
  for (const [name, argv, expectedCode = 0] of CASES) {
    it(`${argv.slice(0, 2).join(' ')} → ${name}`, async () => {
      const { code, stdout, stderr } = await run(argv);
      expect(stderr).toBe('');
      expect(code).toBe(expectedCode);
      expectGolden(`commands/${name}.json`, stdout);
    });
  }

  it('saída humana do matrix bate com o golden', async () => {
    const { stdout } = await run(['matrix', 'fixtures/minimal-cycle', '--node', 'minimal-cycle:src']);
    expectGolden('commands/matrix-minimal.txt', stdout);
  });

  it('nó inexistente dá erro com sugestão', async () => {
    const { code, stderr } = await run(['deps', 'fixtures/modular-di', '--node', 'order/service']);
    expect(code).toBe(1);
    expect(stderr).toContain('modular-di:src/modules/order/service.ts');
  });

  it('caminho inexistente dá erro claro', async () => {
    const { code, stderr } = await run(['scan', 'fixtures/nao-existe', '--no-save']);
    expect(code).toBe(1);
    expect(stderr).toContain('Caminho não encontrado');
  });
});
