import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  MemoryResultStore,
  RemoteAnalyzer,
  RemoteError,
  runAnalysisJob,
  type RepoRef,
  type StoredAnalysis,
} from '../../core/remote/github.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

const work = mkdtempSync(join(tmpdir(), 'structcraft-job-'));
const workRoot = join(work, 'jobs');
const cloneUrl = (ref: RepoRef) => join(work, 'origem', ref.owner, ref.repo);

function makeRepo(owner: string, name: string, fixture: string, extra?: (dir: string) => void): void {
  const dir = join(work, 'origem', owner, name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(FIXTURES_DIR, fixture), dir, { recursive: true });
  extra?.(dir);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args],
      { cwd: dir, stdio: 'ignore' },
    );
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
}

makeRepo('acme', 'ciclo', 'minimal-cycle', (dir) => {
  mkdirSync(join(dir, '.structcraft'), { recursive: true });
  writeFileSync(
    join(dir, '.structcraft', 'baseline.json'),
    JSON.stringify({ schemaVersion: 1, entries: [{ key: 'k', message: 'm' }] }),
  );
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('job de análise', () => {
  it('devolve só o resultado derivado e apaga o clone', async () => {
    const analysis = await runAnalysisJob(
      { owner: 'acme', repo: 'ciclo' },
      { cloneUrl, allowLocalClone: true, workRoot },
    );
    expect(analysis.schemaVersion).toBe(1);
    expect(analysis.key).toBe('acme/ciclo');
    expect(analysis.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(analysis.files).toBeGreaterThan(0);
    expect(analysis.baseline?.entries).toHaveLength(1);
    // nada do código fica no disco
    expect(readdirSync(workRoot)).toEqual([]);
    // e o resultado não guarda caminhos da máquina
    expect(JSON.stringify(analysis)).not.toContain(work);
  });

  it('apaga a pasta também quando falha', async () => {
    await expect(
      runAnalysisJob({ owner: 'acme', repo: 'naoexiste' }, { cloneUrl, allowLocalClone: true, workRoot }),
    ).rejects.toBeInstanceOf(RemoteError);
    expect(existsSync(workRoot) ? readdirSync(workRoot) : []).toEqual([]);
  });
});

describe('RemoteAnalyzer', () => {
  const fake = (key: string): StoredAnalysis => ({
    schemaVersion: 1,
    key,
    ref: { owner: 'a', repo: 'b' },
    sha: '0'.repeat(40),
    model: { schemaVersion: 1, workspace: key, nodes: [], edges: [], findings: [] },
    config: {} as never,
    files: 0,
    analyzedAt: Date.now(),
  });

  it('responde "pending" quando o job passa do prazo e guarda o resultado depois', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((ok) => {
      release = ok;
    });
    const analyzer = new RemoteAnalyzer({
      workRoot,
      job: async () => {
        calls++;
        await gate;
        return fake('a/b');
      },
    });
    const ref = { owner: 'a', repo: 'b' };
    expect(await analyzer.analyzeWithin(ref, 5)).toEqual({ status: 'pending' });
    expect(analyzer.running(ref)).toBe(true);
    // segunda chamada enquanto roda: não dispara outro job
    expect(await analyzer.analyzeWithin(ref, 5)).toEqual({ status: 'pending' });
    release();
    const done = await analyzer.analyzeWithin(ref, 1000);
    expect(done.status).toBe('done');
    expect(await analyzer.cached(ref)).toBeDefined();
    expect(calls).toBe(1);
  });

  it('erro dentro do prazo sobe para quem chamou', async () => {
    const analyzer = new RemoteAnalyzer({
      workRoot,
      job: () => Promise.reject(new RemoteError('não achei', 404)),
    });
    await expect(analyzer.analyzeWithin({ owner: 'x', repo: 'y' }, 1000)).rejects.toThrow('não achei');
  });

  it('o armazenamento em memória respeita tamanho e tempo de vida', async () => {
    const store = new MemoryResultStore(2, 60_000);
    await store.put(fake('1'));
    await store.put(fake('2'));
    await store.put(fake('3'));
    expect(await store.get('1')).toBeUndefined();
    expect(await store.get('3')).toBeDefined();
    const old = new MemoryResultStore(2, 10);
    await old.put({ ...fake('v'), analyzedAt: Date.now() - 1000 });
    expect(await old.get('v')).toBeUndefined();
  });
});
