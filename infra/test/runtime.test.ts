import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  RemoteAnalyzer,
  RemoteError,
  runAnalysisJob,
  type RepoRef,
  type StoredAnalysis,
} from '../../core/remote/github.js';
import { createLambdaJob, lockId } from '../runtime/lambda-job.js';
import type { BlobStore, LockTable, WorkerEvent } from '../runtime/ports.js';
import { BlobResultStore, errorKey, resultKey } from '../runtime/result-store.js';
import { handleWorkerEvent } from '../runtime/worker-handler.js';

class MemoryBlobs implements BlobStore {
  readonly items = new Map<string, string>();
  get(key: string): Promise<string | undefined> {
    return Promise.resolve(this.items.get(key));
  }
  put(key: string, body: string): Promise<void> {
    this.items.set(key, body);
    return Promise.resolve();
  }
}

class MemoryLocks implements LockTable {
  readonly held = new Set<string>();
  acquire(id: string): Promise<boolean> {
    if (this.held.has(id)) return Promise.resolve(false);
    this.held.add(id);
    return Promise.resolve(true);
  }
  release(id: string): Promise<void> {
    this.held.delete(id);
    return Promise.resolve();
  }
}

function analysis(key: string, analyzedAt = Date.now()): StoredAnalysis {
  return {
    schemaVersion: 1,
    key,
    ref: { owner: 'acme', repo: 'app' },
    sha: 'abc',
    model: { workspace: 'app', nodes: [], edges: [] } as unknown as StoredAnalysis['model'],
    config: {},
    files: 3,
    analyzedAt,
  };
}

const ref: RepoRef = { owner: 'acme', repo: 'app' };
const noSleep = () => Promise.resolve();

describe('BlobResultStore', () => {
  it('guarda e lê o resultado; vence depois do prazo', async () => {
    let now = 1_000;
    const store = new BlobResultStore(new MemoryBlobs(), { ttlMs: 100, now: () => now });
    await store.put(analysis('acme/app', 1_000));
    expect((await store.get('acme/app'))?.sha).toBe('abc');
    now = 1_101;
    expect(await store.get('acme/app')).toBeUndefined();
  });

  it('somente leitura não grava', async () => {
    const blobs = new MemoryBlobs();
    await new BlobResultStore(blobs, { ttlMs: 100, readOnly: true }).put(analysis('acme/app'));
    expect(blobs.items.size).toBe(0);
  });

  it('ignora conteúdo inválido ou de outro repositório', async () => {
    const blobs = new MemoryBlobs();
    const store = new BlobResultStore(blobs, { ttlMs: 1e9 });
    await blobs.put(resultKey('acme/app'), 'não é json');
    expect(await store.get('acme/app')).toBeUndefined();
    await blobs.put(resultKey('acme/app'), JSON.stringify(analysis('outro/repo')));
    expect(await store.get('acme/app')).toBeUndefined();
  });

  it('resultado de conta fica em accounts/, separado do público, e não vaza para outra chave', async () => {
    const blobs = new MemoryBlobs();
    const store = new BlobResultStore(blobs, { ttlMs: 1e9 });
    await store.put({ ...analysis('acme/app'), scope: 'acct:a1' });
    expect([...blobs.items.keys()]).toEqual(['accounts/a1/acme/app.json']);
    expect((await store.get('acct:a1/acme/app'))?.scope).toBe('acct:a1');
    expect(await store.get('acme/app')).toBeUndefined();
    expect(await store.get('acct:a2/acme/app')).toBeUndefined();
  });

  it('só devolve falhas registradas depois do início da espera', async () => {
    const store = new BlobResultStore(new MemoryBlobs(), { ttlMs: 1e9 });
    await store.recordFailure('acme/app', { message: 'falhou', status: 404, at: 50 });
    expect(await store.failure('acme/app', 60)).toBeUndefined();
    const error = await store.failure('acme/app', 40);
    expect(error).toBeInstanceOf(RemoteError);
    expect(error?.status).toBe(404);
  });
});

describe('createLambdaJob', () => {
  it('recusa repositório privado até o token chegar à Lambda de análise', async () => {
    const job = createLambdaJob({
      store: new BlobResultStore(new MemoryBlobs(), { ttlMs: 1e9 }),
      locks: new MemoryLocks(),
      invoke: () => Promise.resolve(),
      sleep: noSleep,
    });
    const access = {
      scope: 'acct:a1',
      token: () => Promise.resolve('t'),
      canRead: () => Promise.resolve(true),
    };
    await expect(job(ref, access)).rejects.toMatchObject({ status: 501 });
  });

  it('pega a trava, dispara a análise uma vez e devolve o resultado quando ele aparece', async () => {
    const blobs = new MemoryBlobs();
    const store = new BlobResultStore(blobs, { ttlMs: 1e9 });
    const locks = new MemoryLocks();
    const events: WorkerEvent[] = [];
    let polls = 0;
    const job = createLambdaJob({
      store,
      locks,
      invoke: (event) => {
        events.push(event);
        return Promise.resolve();
      },
      sleep: async () => {
        polls++;
        if (polls === 2) await blobs.put(resultKey('acme/app'), JSON.stringify(analysis('acme/app')));
      },
    });
    const result = await job(ref);
    expect(result.key).toBe('acme/app');
    expect(events).toEqual([{ repo: 'acme/app' }]);
    expect(locks.held.has(lockId('acme/app'))).toBe(true); // quem solta é a Lambda de análise
  });

  it('se outra Lambda web já disparou, só espera, sem disparar de novo', async () => {
    const blobs = new MemoryBlobs();
    const locks = new MemoryLocks();
    await locks.acquire(lockId('acme/app'));
    let invoked = 0;
    await blobs.put(resultKey('acme/app'), JSON.stringify(analysis('acme/app')));
    const job = createLambdaJob({
      store: new BlobResultStore(blobs, { ttlMs: 1e9 }),
      locks,
      invoke: () => {
        invoked++;
        return Promise.resolve();
      },
      sleep: noSleep,
    });
    await job(ref);
    expect(invoked).toBe(0);
  });

  it('propaga a falha que a Lambda de análise registrou', async () => {
    const blobs = new MemoryBlobs();
    const store = new BlobResultStore(blobs, { ttlMs: 1e9 });
    const job = createLambdaJob({
      store,
      locks: new MemoryLocks(),
      invoke: () =>
        store.recordFailure('acme/app', {
          message: 'Repositório não encontrado',
          status: 404,
          at: Date.now(),
        }),
      sleep: noSleep,
    });
    await expect(job(ref)).rejects.toMatchObject({ status: 404, message: 'Repositório não encontrado' });
  });

  it('desiste depois do prazo', async () => {
    let now = 0;
    const job = createLambdaJob({
      store: new BlobResultStore(new MemoryBlobs(), { ttlMs: 1e9 }),
      locks: new MemoryLocks(),
      invoke: () => Promise.resolve(),
      deadlineMs: 1000,
      now: () => now,
      sleep: () => {
        now += 600;
        return Promise.resolve();
      },
    });
    await expect(job(ref)).rejects.toMatchObject({ status: 504 });
  });

  it('solta a trava se não conseguiu disparar a análise', async () => {
    const locks = new MemoryLocks();
    const job = createLambdaJob({
      store: new BlobResultStore(new MemoryBlobs(), { ttlMs: 1e9 }),
      locks,
      invoke: () => Promise.reject(new Error('sem permissão')),
      sleep: noSleep,
    });
    await expect(job(ref)).rejects.toThrow('sem permissão');
    expect(locks.held.size).toBe(0);
  });

  it('com o RemoteAnalyzer, responde "em andamento" e depois o resultado guardado', async () => {
    const blobs = new MemoryBlobs();
    const store = new BlobResultStore(blobs, { ttlMs: 1e9, readOnly: true });
    const job = createLambdaJob({
      store,
      locks: new MemoryLocks(),
      invoke: () => Promise.resolve(),
      pollMs: 5,
    });
    const analyzer = new RemoteAnalyzer({ job, store });
    try {
      expect((await analyzer.analyzeWithin(ref, 20)).status).toBe('pending');
      await blobs.put(resultKey('acme/app'), JSON.stringify(analysis('acme/app')));
      const done = await analyzer.analyzeWithin(ref, 1000);
      expect(done.status).toBe('done');
      expect(await analyzer.cached(ref)).toBeDefined();
    } finally {
      analyzer.dispose();
    }
  });
});

describe('handleWorkerEvent', () => {
  const work = mkdtempSync(join(tmpdir(), 'structcraft-worker-'));
  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  const origin = join(work, 'origem', 'acme', 'app');
  mkdirSync(origin, { recursive: true });
  cpSync(new URL('../../fixtures/minimal-cycle', import.meta.url).pathname, origin, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args],
      {
        cwd: origin,
        stdio: 'ignore',
      },
    );
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  const jobOptions = {
    workRoot: join(work, 'jobs'),
    allowLocalClone: true,
    cloneUrl: (r: RepoRef) => join(work, 'origem', r.owner, r.repo),
  };

  it('analisa, grava só o resultado, solta a trava e publica a métrica', async () => {
    const blobs = new MemoryBlobs();
    const locks = new MemoryLocks();
    await locks.acquire(lockId('acme/app'));
    const lines: string[] = [];
    const result = await handleWorkerEvent(
      { repo: 'acme/app' },
      {
        store: new BlobResultStore(blobs, { ttlMs: 0 }),
        locks,
        job: runAnalysisJob,
        jobOptions,
        log: (line) => lines.push(line),
      },
    );
    expect(result).toEqual({ ok: true, status: 200 });
    const stored = JSON.parse(blobs.items.get(resultKey('acme/app')) ?? '{}') as StoredAnalysis;
    expect(stored.key).toBe('acme/app');
    expect(stored.model.nodes.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored)).not.toContain('import '); // sem código-fonte
    expect(locks.held.size).toBe(0);
    expect(lines.join('\n')).toContain('"Analyses":1');
  });

  it('grava a falha com mensagem do serviço e solta a trava', async () => {
    const blobs = new MemoryBlobs();
    const locks = new MemoryLocks();
    await locks.acquire(lockId('acme/nada'));
    const result = await handleWorkerEvent(
      { repo: 'acme/nada' },
      {
        store: new BlobResultStore(blobs, { ttlMs: 0 }),
        locks,
        job: runAnalysisJob,
        jobOptions,
        log: () => undefined,
      },
    );
    expect(result.ok).toBe(false);
    expect(blobs.items.get(errorKey('acme/nada'))).toContain('acme/nada');
    expect(locks.held.size).toBe(0);
  });

  it('erro inesperado vira mensagem genérica, sem detalhes internos', async () => {
    const blobs = new MemoryBlobs();
    await handleWorkerEvent(
      { repo: 'acme/app' },
      {
        store: new BlobResultStore(blobs, { ttlMs: 0 }),
        locks: new MemoryLocks(),
        job: () => Promise.reject(new Error('https://x:segredo@github.com/a/b falhou')),
        log: () => undefined,
      },
    );
    const body = blobs.items.get(errorKey('acme/app')) ?? '';
    expect(body).toContain('Falha ao analisar acme/app.');
    expect(body).not.toContain('segredo');
  });

  it('aceita branch no evento e recusa repositório inválido', async () => {
    const seen: RepoRef[] = [];
    const deps = {
      store: new BlobResultStore(new MemoryBlobs(), { ttlMs: 0 }),
      locks: new MemoryLocks(),
      job: (r: RepoRef) => {
        seen.push(r);
        return Promise.resolve(analysis('acme/app@feat/x'));
      },
      log: () => undefined,
    };
    expect((await handleWorkerEvent({ repo: 'acme/app@feat/x' }, deps)).ok).toBe(true);
    expect(seen).toEqual([{ owner: 'acme', repo: 'app', ref: 'feat/x' }]);
    expect(await handleWorkerEvent({ repo: '../etc' }, deps)).toEqual({ ok: false, status: 400 });
    expect(await handleWorkerEvent(null, deps)).toEqual({ ok: false, status: 400 });
  });
});
