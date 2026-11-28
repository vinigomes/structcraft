import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { runCli } from '../../cli/program.js';
import { createRegistry } from '../../core/commands/index.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

const work = mkdtempSync(join(tmpdir(), 'structcraft-gate-'));
cpSync(join(FIXTURES_DIR, 'layers'), join(work, 'layers'), { recursive: true });
const repo = join(work, 'layers');

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

async function run(argv: string[]) {
  let stdout = '';
  const code = await runCli(createRegistry(), argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stdout += t),
    cwd: repo,
  });
  return { code, stdout };
}

describe('gate de CI (baseline-save + check)', () => {
  it('sem baseline, tudo é regressão e o código de saída é 1', async () => {
    const { code, stdout } = await run(['check']);
    expect(code).toBe(1);
    expect(stdout).toContain('baseline não encontrado');
  });

  it('depois do baseline-save passa; uma violação nova falha com relatório JUnit e GitLab', async () => {
    expect((await run(['baseline-save'])).code).toBe(0);
    expect(existsSync(join(repo, '.structcraft', 'baseline.json'))).toBe(true);
    expect((await run(['check'])).code).toBe(0);

    appendFileSync(
      join(repo, 'src/modules/order/dao.ts'),
      "import { router } from './router';\nexport const r = router;\n",
    );

    const junit = await run(['check', '--format', 'junit']);
    expect(junit.code).toBe(1);
    expect(junit.stdout).toContain(
      '<failure message="Camada &quot;dados&quot; não pode depender da camada superior &quot;entrada&quot;',
    );

    const gitlab = await run(['check', '--format', 'gitlab', '--out', 'gl-code-quality.json']);
    expect(gitlab.code).toBe(1);
    const issues = JSON.parse(readFileSync(join(repo, 'gl-code-quality.json'), 'utf8')) as {
      check_name: string;
      location: { path: string };
    }[];
    expect(
      issues.some(
        (i) =>
          i.check_name === 'structcraft/rule-violation' && i.location.path === 'src/modules/order/dao.ts',
      ),
    ).toBe(true);

    const github = await run(['check', '--format', 'github']);
    expect(github.stdout).toMatch(
      /^::error file=src\/modules\/order\/dao\.ts,line=\d+,title=StructCraft \(rule-violation\)::/m,
    );
  });

  it('simulate devolve plano em Markdown', async () => {
    const { code, stdout } = await run([
      'simulate',
      '--actions',
      JSON.stringify([
        {
          type: 'cut',
          from: 'layers:src/modules/order/dao.ts',
          to: 'layers:src/modules/order/controller.ts',
        },
      ]),
    ]);
    expect(code).toBe(0);
    expect(stdout).toContain('# Plano de refatoração');
    expect(stdout).toContain('| Violações de regra |');
  });
});
