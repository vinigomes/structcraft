import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  historyTrend,
  measure,
  sampleIndexes,
  type HistoryPoint,
  type HistorySeries,
} from '../../core/analysis/history.js';
import { createRegistry } from '../../core/commands/index.js';
import { scanWorkspace } from '../../core/extract/scan.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

describe('amostragem de commits', () => {
  it('pega todos quando cabem', () => {
    expect(sampleIndexes(4, 10)).toEqual([0, 1, 2, 3]);
  });
  it('espalha por igual e inclui o primeiro e o último', () => {
    expect(sampleIndexes(100, 5)).toEqual([0, 25, 50, 74, 99]);
    expect(sampleIndexes(10, 2)).toEqual([0, 9]);
  });
  it('com max 1 fica só o mais novo', () => {
    expect(sampleIndexes(10, 1)).toEqual([9]);
  });
  it('vazio', () => {
    expect(sampleIndexes(0, 5)).toEqual([]);
  });
});

describe('métricas de um modelo', () => {
  it('mede o ciclo do fixture minimal-cycle', () => {
    const { model, workspace } = scanWorkspace(join(FIXTURES_DIR, 'minimal-cycle'));
    const m = measure(model, workspace.config);
    expect(m.files).toBe(3);
    expect(m.cycles).toBe(1);
    expect(m.largestCycle).toBe(3);
    expect(m.nodesInCycles).toBe(3);
    expect(m.violations).toBe(0);
  });

  it('tendência: menos ciclos é melhora; mais arquivos é só mudança', () => {
    const base = {
      files: 3,
      dependencies: 3,
      cycles: 1,
      nodesInCycles: 3,
      largestCycle: 3,
      violations: 2,
      excessTotal: 3,
      excessMax: 3,
    };
    const points: HistoryPoint[] = [
      { sha: 'a', date: '2026-01-01', subject: 'a', metrics: base },
      {
        sha: 'b',
        date: '2026-01-02',
        subject: 'b',
        metrics: { ...base, files: 5, cycles: 0, nodesInCycles: 0, largestCycle: 0, violations: 3 },
      },
    ];
    const t = Object.fromEntries(historyTrend(points).map((x) => [x.key, x]));
    expect(t['cycles']?.direction).toBe('better');
    expect(t['violations']?.direction).toBe('worse');
    expect(t['files']?.direction).toBe('changed');
    expect(t['excessTotal']?.direction).toBe('same');
    expect(t['violations']?.delta).toBe(1);
  });
});

// ---------- repositório git sintético ----------

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Teste',
  GIT_AUTHOR_EMAIL: 'teste@example.com',
  GIT_COMMITTER_NAME: 'Teste',
  GIT_COMMITTER_EMAIL: 'teste@example.com',
};

function git(cwd: string, args: string[], date?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...GIT_ENV, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
  });
}

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
}

function commit(repo: string, message: string, n: number): void {
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', message], `2026-01-0${n}T12:00:00+00:00`);
}

/**
 * Histórico com 5 commits; o workspace fica em app/:
 *  1. a → b
 *  2. b → a: nasce um ciclo
 *  3. corta o ciclo (app/ volta a ser igual ao commit 1)
 *  4. só muda o README da raiz (fora de app/): mesma árvore, métricas reaproveitadas
 *  5. dao importa service: viola as camadas padrão
 */
let repo = '';
let app = '';

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'structcraft-history-test-'));
  app = join(repo, 'app');
  git(repo, ['init', '-q', '-b', 'main']);
  write(repo, { 'README.md': 'v1\n' });
  write(app, {
    'tsconfig.json': '{ "compilerOptions": { "strict": true } }\n',
    'src/a.ts': "import { b } from './b';\nexport const a = () => b;\n",
    'src/b.ts': 'export const b = 1;\n',
  });
  commit(repo, 'Início', 1);
  write(app, { 'src/b.ts': "import { a } from './a';\nexport const b = 1;\nexport const c = a;\n" });
  commit(repo, 'Cria ciclo', 2);
  write(app, { 'src/b.ts': 'export const b = 1;\n' });
  commit(repo, 'Corta ciclo', 3);
  write(repo, { 'README.md': 'v2\n' });
  commit(repo, 'Docs', 4);
  write(app, {
    'src/order/service.ts': 'export const total = 1;\n',
    'src/order/dao.ts': "import { total } from './service';\nexport const load = () => total;\n",
  });
  commit(repo, 'Dao chama service', 5);
});

afterAll(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

interface Out {
  points: HistoryPoint[];
  computed: number;
  reused: number;
  skipped: { sha: string; reason: string }[];
  totalCommits: number;
  trend: { key: string; direction: string }[];
  out?: string;
}

const invoke = async (input: Record<string, unknown>) =>
  (await createRegistry().invoke('history', input, { cwd: repo })) as Out;

describe('structcraft history', () => {
  it('mede cada commit sem mexer no repositório', async () => {
    const head = git(repo, ['rev-parse', 'HEAD']);
    const o = await invoke({ path: 'app', cache: false });
    expect(o.totalCommits).toBe(5);
    expect(o.points.map((p) => p.subject)).toEqual([
      'Início',
      'Cria ciclo',
      'Corta ciclo',
      'Docs',
      'Dao chama service',
    ]);
    expect(o.points.map((p) => p.metrics.cycles)).toEqual([0, 1, 0, 0, 0]);
    expect(o.points.map((p) => p.metrics.violations)).toEqual([0, 0, 0, 0, 1]);
    expect(o.points.map((p) => p.metrics.files)).toEqual([2, 2, 2, 2, 4]);
    // o commit 3 volta app/ ao estado do 1, e o 4 só mexe fora de app/: mesma árvore, nada a reanalisar
    expect(o.computed).toBe(3);
    expect(o.reused).toBe(2);
    expect(o.trend.find((t) => t.key === 'violations')?.direction).toBe('worse');
    // nada mudou no repo do usuário
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(repo, ['status', '--porcelain'])).toBe('');
  });

  it('amostra até max commits, sempre com o primeiro e o último', async () => {
    const o = await invoke({ path: 'app', cache: false, max: 2 });
    expect(o.points.map((p) => p.subject)).toEqual(['Início', 'Dao chama service']);
  });

  it('aceita intervalos do git', async () => {
    const o = await invoke({ path: 'app', cache: false, range: 'HEAD~2..HEAD' });
    expect(o.points.map((p) => p.subject)).toEqual(['Docs', 'Dao chama service']);
  });

  it('grava o cache e reaproveita na próxima execução, com saída idêntica', async () => {
    const first = await invoke({ path: 'app' });
    expect(existsSync(join(app, '.structcraft', 'history.json'))).toBe(true);
    const second = await invoke({ path: 'app' });
    expect(second.computed).toBe(0);
    expect(second.reused).toBe(5);
    expect(second.points).toEqual(first.points);
    // só o cache aparece como novo no repo
    expect(git(repo, ['status', '--porcelain', '--untracked-files=all'])).toBe(
      '?? app/.structcraft/history.json\n',
    );
    rmSync(join(app, '.structcraft'), { recursive: true, force: true });
  });

  it('config current aplica as regras de hoje a todo o histórico', async () => {
    write(app, {
      'structcraft.yml': "rules:\n  - forbid: { from: 'src/a.ts', to: 'src/b.ts' }\n",
    });
    try {
      const current = await invoke({ path: 'app', cache: false });
      expect(current.points.map((p) => p.metrics.violations)).toEqual([1, 1, 1, 1, 2]);
      const own = await invoke({ path: 'app', cache: false, config: 'commit' });
      expect(own.points.map((p) => p.metrics.violations)).toEqual([0, 0, 0, 0, 1]);
    } finally {
      rmSync(join(app, 'structcraft.yml'));
    }
  });

  it('pula commits em que a pasta ainda não existia', async () => {
    write(repo, { 'late/src/x.ts': 'export const x = 1;\n' });
    commit(repo, 'Pasta nova', 6);
    try {
      const o = await invoke({ path: 'late', cache: false });
      expect(o.points).toHaveLength(1);
      expect(o.skipped).toHaveLength(5);
      expect(o.skipped[0]?.reason).toContain('não existe');
    } finally {
      git(repo, ['reset', '-q', '--hard', 'HEAD~1']);
    }
  });

  it('gera a interface aberta na aba Evolução', async () => {
    const o = await invoke({ path: 'app', cache: false, out: 'out/history.html' });
    expect(o.out).toBe('out/history.html');
    const html = readFileSync(join(repo, 'out', 'history.html'), 'utf8');
    expect(html).toContain('"view":"history"');
    expect(html).toContain('Dao chama service');
    rmSync(join(repo, 'out'), { recursive: true, force: true });
  });

  it('report inclui a última série salva', async () => {
    await invoke({ path: 'app' });
    await createRegistry().invoke('report', { path: 'app', out: 'out/report.html' }, { cwd: repo });
    const html = readFileSync(join(repo, 'out', 'report.html'), 'utf8');
    expect(html).toContain('"history":{');
    rmSync(join(repo, 'out'), { recursive: true, force: true });
    rmSync(join(app, '.structcraft'), { recursive: true, force: true });
  });

  it('recusa faixas que parecem opções do git', async () => {
    await expect(invoke({ path: 'app', range: '--all' })).rejects.toThrow('Faixa de commits inválida');
    await expect(invoke({ path: 'app', range: 'HEAD;rm -rf' })).rejects.toThrow('Faixa de commits inválida');
  });

  it('pasta fora de um repositório git dá erro claro', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'structcraft-nogit-'));
    try {
      cpSync(join(FIXTURES_DIR, 'minimal-cycle'), join(plain, 'minimal-cycle'), { recursive: true });
      await expect(
        createRegistry().invoke('history', { path: 'minimal-cycle', cache: false }, { cwd: plain }),
      ).rejects.toThrow('Não é um repositório git');
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

// A view é TSX do app (tsconfig próprio); importada pelo caminho em variável para o tsc da raiz não compilá-la.
const VIEW_PATH = '../../app/src/views/History.js';
type HistoryView = (props: { series: HistorySeries }) => ReactElement;

describe('aba Evolução', () => {
  it('desenha um gráfico por métrica e uma linha por commit', async () => {
    const { History } = (await import(/* @vite-ignore */ VIEW_PATH)) as { History: HistoryView };
    const o = await invoke({ path: 'app', cache: false });
    const html = renderToStaticMarkup(
      createElement(History, {
        series: { schemaVersion: 1, workspace: 'app', range: 'HEAD', points: o.points },
      }),
    );
    expect(html.match(/class="sparkline/g)).toHaveLength(8);
    expect(html.match(/<tr/g)).toHaveLength(6);
    expect(html).toContain('Evolução da estrutura');
    expect(html).toContain('piorou');
  });
});
