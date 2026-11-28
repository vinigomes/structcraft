import { describe, expect, it } from 'vitest';

import { runCli } from '../../cli/program.js';
import { createRegistry } from '../../core/commands/index.js';
import { expectGolden } from '../helpers/golden.js';

async function run(argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(createRegistry(), argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    cwd: '/tmp',
  });
  return { code, stdout, stderr };
}

describe('CLI', () => {
  it('commands --json bate com o golden', async () => {
    const { code, stdout } = await run(['commands', '--json']);
    expect(code).toBe(0);
    expectGolden('cli/commands.json', stdout);
  });

  it('commands (humano) bate com o golden', async () => {
    const { code, stdout } = await run(['commands']);
    expect(code).toBe(0);
    expectGolden('cli/commands.txt', stdout);
  });

  it('version --json devolve nome e versão do package.json', async () => {
    const { code, stdout } = await run(['version', '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ name: 'structcraft' });
  });

  it('é determinístico: duas execuções, mesmos bytes', async () => {
    const first = await run(['commands', '--json']);
    const second = await run(['commands', '--json']);
    expect(first.stdout).toBe(second.stdout);
  });

  it('JSON inválido em --input sai com código 2', async () => {
    const { code, stderr } = await run(['version', '--input', '{"x":']);
    expect(code).toBe(2);
    expect(stderr).toContain('JSON inválido');
  });

  it('comando desconhecido sai com código 2', async () => {
    const { code } = await run(['nao-existe']);
    expect(code).toBe(2);
  });

  it('--help sai com código 0 e lista os comandos', async () => {
    const { code, stdout } = await run(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('commands');
    expect(stdout).toContain('version');
  });
});
