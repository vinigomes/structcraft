import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { analyze } from '../src/analysis.js';
import { DEFAULT_OPTIONS, resolveFileId, summary, toDiagnostics } from '../src/diagnostics.js';
import { runInWorker } from '../src/runner.js';
import { EXT_ROOT, fixture } from './helpers.js';

describe('análise', () => {
  it('acha o ciclo e aponta o corte no import que fecha o ciclo', async () => {
    const result = await analyze(fixture('minimal-cycle'));
    expect(result.cycles).toHaveLength(1);
    expect(result.files).toBe(3);
    expect(result.payload.mode).toBe('live');

    const diags = toDiagnostics(result);
    expect(diags).toEqual([
      {
        file: join(fixture('minimal-cycle'), 'src', 'c.ts'),
        line: 1,
        level: 'warning',
        code: 'cycle',
        message:
          'Esta dependência fecha um ciclo entre 3 itens em minimal-cycle:src (a.ts, b.ts, c.ts). ' +
          'Corte sugerido: minimal-cycle:src/c.ts → minimal-cycle:src/a.ts.',
      },
    ]);
    expect(summary(result)).toBe('1 ciclo');
  });

  it('marca cada violação de camada na linha do import', async () => {
    const result = await analyze(fixture('layers'));
    expect(result.violations).toHaveLength(3);
    const rules = toDiagnostics(result, { ...DEFAULT_OPTIONS, rules: 'error' }).filter(
      (d) => d.code === 'rule-violation',
    );
    expect(
      rules.map((d) => [
        d.file
          .slice(fixture('layers').length + 1)
          .split('\\')
          .join('/'),
        d.line,
      ]),
    ).toEqual([
      ['src/modules/billing/service.ts', 1],
      ['src/modules/order/dao.ts', 1],
      ['src/shared/money.ts', 1],
    ]);
    expect(rules.every((d) => d.level === 'error')).toBe(true);
    expect(rules[1]?.message).toBe(
      'Camada "dados" não pode depender da camada superior "controle": ' +
        'layers:src/modules/order/dao.ts → layers:src/modules/order/controller.ts',
    );
  });

  it('inclui achados da extração com local, e respeita a opção de desligar', async () => {
    const result = await analyze(fixture('submodule'));
    const on = toDiagnostics(result);
    expect(on).toHaveLength(1);
    expect(on[0]).toMatchObject({ code: 'credential-in-config', level: 'error', line: 3 });
    expect(on[0]?.message).not.toMatch(/:\/\/[^/\s]+@/);
    expect(toDiagnostics(result, { ...DEFAULT_OPTIONS, extraction: false })).toEqual([]);
  });

  it('não converte ids que escapam da pasta do repo', () => {
    const roots = { r: fixture('minimal-cycle') };
    expect(resolveFileId(roots, 'r:src/a.ts')).toBe(join(fixture('minimal-cycle'), 'src', 'a.ts'));
    expect(resolveFileId(roots, 'r:../layers/tsconfig.json')).toBeUndefined();
    expect(resolveFileId(roots, 'outro:src/a.ts')).toBeUndefined();
    expect(resolveFileId(roots, 'r:src/nao-existe.ts')).toBeUndefined();
  });

  it('o worker empacotado dá o mesmo resultado que a análise direta', async () => {
    const direct = await analyze(fixture('layers'));
    const viaWorker = await runInWorker(join(EXT_ROOT, 'dist', 'worker.js'), fixture('layers'));
    expect(viaWorker.cycles).toEqual(direct.cycles);
    expect(viaWorker.violations).toEqual(direct.violations);
    expect(viaWorker.payload.model).toEqual(direct.payload.model);
  });

  it('o worker devolve erro legível para caminho inexistente', async () => {
    await expect(runInWorker(join(EXT_ROOT, 'dist', 'worker.js'), fixture('nao-existe'))).rejects.toThrow(
      /Caminho não encontrado/,
    );
  });
});
