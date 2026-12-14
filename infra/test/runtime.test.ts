import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import {
  RemoteAnalyzer,
  RemoteError,
  runAnalysisJob,
  type JobOptions,
  type RepoAccess,
  type RepoRef,
  type StoredAnalysis,
} from '../../core/remote/github.js';
import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  type AttributeValue,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb';

import { dynamoKeyValueStore } from '../runtime/aws.js';
import { createLambdaJob, lockId } from '../runtime/lambda-job.js';
import type { BlobStore, LockTable, TokenCipher, WorkerEvent } from '../runtime/ports.js';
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

/** Cifra falsa: guarda o token fora do evento e só devolve com o mesmo contexto. */
class FakeCipher implements TokenCipher {
  private readonly sealed = new Map<string, { token: string; context: string }>();
  seal(token: string, context: Record<string, string>): Promise<string> {
    const id = `selado-${String(this.sealed.size + 1)}`;
    this.sealed.set(id, { token, context: JSON.stringify(context) });
    return Promise.resolve(id);
  }
  open(sealed: string, context: Record<string, string>): Promise<string> {
    const entry = this.sealed.get(sealed);
    if (entry?.context !== JSON.stringify(context)) return Promise.reject(new Error('contexto errado'));
    return Promise.resolve(entry.token);
  }
}

const privateAccess = {
  scope: 'acct:a1',
  token: () => Promise.resolve('ghu_segredo'),
  canRead: () => Promise.resolve(true),
};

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
  it('sem cifra configurada, recusa repositório privado', async () => {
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

  it('repositório privado: manda o token cifrado com a conta e espera o resultado na conta', async () => {
    const blobs = new MemoryBlobs();
    const locks = new MemoryLocks();
    const events: WorkerEvent[] = [];
    const job = createLambdaJob({
      store: new BlobResultStore(blobs, { ttlMs: 1e9 }),
      locks,
      cipher: new FakeCipher(),
      invoke: async (event) => {
        events.push(event);
        expect(locks.held.has(lockId('acct:a1/acme/app'))).toBe(true);
        // o resultado público do mesmo repositório não serve para a conta
        await blobs.put(resultKey('acme/app'), JSON.stringify(analysis('acme/app')));
        await blobs.put(
          resultKey('acct:a1/acme/app'),
          JSON.stringify({ ...analysis('acme/app'), scope: 'acct:a1' }),
        );
      },
      sleep: noSleep,
    });
    const result = await job(ref, privateAccess);
    expect(result.scope).toBe('acct:a1');
    expect(events).toEqual([{ repo: 'acme/app', scope: 'acct:a1', token: 'selado-1' }]);
    expect(JSON.stringify(events)).not.toContain('ghu_segredo');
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
  cpSync(fileURLToPath(new URL('../../fixtures/minimal-cycle', import.meta.url)), origin, {
    recursive: true,
  });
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

  it('repositório privado: abre o token só para a conta e o repositório do pedido', async () => {
    const cipher = new FakeCipher();
    const blobs = new MemoryBlobs();
    const locks = new MemoryLocks();
    await locks.acquire(lockId('acct:a1/acme/app'));
    const token = await cipher.seal('ghu_segredo', {
      purpose: 'structcraft-clone',
      scope: 'acct:a1',
      repo: 'acme/app',
    });
    const seen: string[] = [];
    const deps = {
      store: new BlobResultStore(blobs, { ttlMs: 0 }),
      locks,
      cipher,
      jobOptions,
      job: async (r: RepoRef, o: JobOptions, access?: RepoAccess) => {
        seen.push(await (access?.token(r) ?? Promise.resolve('sem token')));
        return runAnalysisJob(r, o, access);
      },
      log: () => undefined,
    };
    const ok = await handleWorkerEvent({ repo: 'acme/app', scope: 'acct:a1', token }, deps);
    expect(ok).toEqual({ ok: true, status: 200 });
    expect(seen).toEqual(['ghu_segredo']);
    const stored = JSON.parse(blobs.items.get(resultKey('acct:a1/acme/app')) ?? '{}') as StoredAnalysis;
    expect(stored.scope).toBe('acct:a1');
    expect(blobs.items.has(resultKey('acme/app'))).toBe(false);
    expect(locks.held.size).toBe(0);

    // o mesmo token não abre para outra conta: a falha fica na conta pedida, sem o token
    const other = await handleWorkerEvent({ repo: 'acme/app', scope: 'acct:a2', token }, deps);
    expect(other).toEqual({ ok: false, status: 401 });
    expect(blobs.items.get(errorKey('acct:a2/acme/app'))).toContain('Conecte de novo');
    expect(errorKey('acct:a2/acme/app')).toBe('errors/accounts/a2/acme/app.json');
    expect([...blobs.items.values()].join()).not.toContain('ghu_segredo');
    // conta em formato inválido e token sem cifra configurada
    const withoutCipher = { ...deps };
    delete (withoutCipher as { cipher?: TokenCipher }).cipher;
    expect(await handleWorkerEvent({ repo: 'acme/app', scope: 'acct:../x', token }, deps)).toEqual({
      ok: false,
      status: 400,
    });
    expect(await handleWorkerEvent({ repo: 'acme/app', scope: 'acct:a1', token }, withoutCipher)).toEqual({
      ok: false,
      status: 501,
    });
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
    expect((await handleWorkerEvent({ repo: 'gitlab.com/grupo/sub/app@main' }, deps)).ok).toBe(true);
    expect(seen[1]).toEqual({ owner: 'grupo/sub', repo: 'app', ref: 'main', host: 'gitlab.com' });
    expect((await handleWorkerEvent({ repo: 'bitbucket.org/acme/api@dev' }, deps)).ok).toBe(true);
    expect(seen[2]).toEqual({ owner: 'acme', repo: 'api', ref: 'dev', host: 'bitbucket.org' });
    expect(await handleWorkerEvent({ repo: 'bitbucket.org/acme/api/extra' }, deps)).toEqual({
      ok: false,
      status: 400,
    });
    expect(await handleWorkerEvent({ repo: '../etc' }, deps)).toEqual({ ok: false, status: 400 });
    expect(await handleWorkerEvent({ repo: 'evil.com/a/b' }, deps)).toEqual({ ok: false, status: 400 });
    expect(await handleWorkerEvent(null, deps)).toEqual({ ok: false, status: 400 });
  });
});

/**
 * DynamoDB falso, só com o que o armazenamento do login usa: GetItem, PutItem (com ou sem a
 * condição de "não existe ou venceu") e DeleteItem com o item antigo.
 */
class FakeDynamo {
  readonly items = new Map<string, Record<string, AttributeValue>>();
  readonly sent: unknown[] = [];
  send(command: unknown): Promise<unknown> {
    this.sent.push(command);
    if (command instanceof GetItemCommand) {
      return Promise.resolve({ Item: this.items.get(command.input.Key?.['pk']?.S ?? '') });
    }
    if (command instanceof PutItemCommand) {
      const item = command.input.Item ?? {};
      const pk = item['pk']?.S ?? '';
      const old = this.items.get(pk);
      if (command.input.ConditionExpression && old) {
        const now = Number(command.input.ExpressionAttributeValues?.[':now']?.N);
        const exp = old['exp']?.N;
        if (exp === undefined || Number(exp) > now) {
          return Promise.reject(
            new ConditionalCheckFailedException({ message: 'condição', $metadata: {}, Item: old }),
          );
        }
      }
      this.items.set(pk, item);
      return Promise.resolve({});
    }
    if (command instanceof DeleteItemCommand) {
      const pk = command.input.Key?.['pk']?.S ?? '';
      const old = this.items.get(pk);
      this.items.delete(pk);
      return Promise.resolve(command.input.ReturnValues === 'ALL_OLD' ? { Attributes: old } : {});
    }
    return Promise.reject(new Error('comando inesperado'));
  }
}

describe('dynamoKeyValueStore', () => {
  function setup() {
    let clock = 1_000_000;
    const db = new FakeDynamo();
    const kv = dynamoKeyValueStore('contas', db as unknown as DynamoDBClient, () => clock);
    return { db, kv, advance: (ms: number) => (clock += ms) };
  }

  it('grava, lê e apaga; o prazo vale na leitura e vira TTL em segundos', async () => {
    const { db, kv, advance } = setup();
    await kv.put('account#a', '{"id":"a"}');
    await kv.put('code#x', 'c', 1_000_500);
    expect(await kv.get('account#a')).toBe('{"id":"a"}');
    expect(db.items.get('code#x')?.['expiresAt']?.N).toBe('1001');
    expect(await kv.get('code#x')).toBe('c');
    advance(500);
    // o TTL do DynamoDB pode demorar: a leitura já trata como vencido
    expect(await kv.get('code#x')).toBeUndefined();
    await kv.delete('account#a');
    expect(await kv.get('account#a')).toBeUndefined();
    const gets = db.sent.filter((c) => c instanceof GetItemCommand);
    expect(gets.every((c) => c.input.ConsistentRead === true)).toBe(true);
  });

  it('take entrega o valor uma vez só', async () => {
    const { kv } = setup();
    await kv.put('code#y', 'uma-vez', 2_000_000);
    expect(await kv.take('code#y')).toBe('uma-vez');
    expect(await kv.take('code#y')).toBeUndefined();
  });

  it('putIfAbsent devolve o valor que já estava e grava por cima do vencido', async () => {
    const { kv, advance } = setup();
    expect(await kv.putIfAbsent('ghuser#1', 'a_1')).toBeUndefined();
    expect(await kv.putIfAbsent('ghuser#1', 'a_2')).toBe('a_1');
    await kv.put('pending#p', 'x', 1_000_100);
    advance(100);
    expect(await kv.putIfAbsent('pending#p', 'y')).toBeUndefined();
    expect(await kv.get('pending#p')).toBe('y');
  });
});
