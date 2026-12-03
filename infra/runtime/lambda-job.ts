import {
  RemoteError,
  repoSlug,
  storeKey,
  type AnalysisJob,
  type RepoAccess,
  type RepoRef,
} from '../../core/remote/github.js';
import {
  tokenContext,
  type InvokeWorker,
  type LockTable,
  type TokenCipher,
  type WorkerEvent,
} from './ports.js';
import type { BlobResultStore } from './result-store.js';

/** A Lambda de análise vai até 15 minutos; a trava dura um pouco mais e some sozinha se ela morrer. */
export const LOCK_TTL_SECONDS = 16 * 60;

export interface LambdaJobOptions {
  store: BlobResultStore;
  locks: LockTable;
  invoke: InvokeWorker;
  /** Cifra do token para repositórios privados. Sem ela, só repositórios públicos. */
  cipher?: TokenCipher;
  /** Intervalo entre leituras do resultado. */
  pollMs?: number;
  /** Quanto esperar o resultado antes de desistir. */
  deadlineMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Trava por resultado: o mesmo repositório em contas diferentes são análises separadas. */
export const lockId = (key: string): string => `job#${key}`;

/**
 * Job de análise que roda em outra Lambda. Pega a trava do repositório (se outra Lambda web já
 * disparou a análise, só espera), dispara a Lambda de análise sem esperar e lê o resultado
 * guardado até ele aparecer ou a análise registrar uma falha.
 *
 * A Lambda web responde "em andamento" antes disso (o `RemoteAnalyzer` corta a espera); a
 * chamada seguinte encontra o resultado guardado.
 */
export function createLambdaJob(options: LambdaJobOptions): AnalysisJob {
  const pollMs = options.pollMs ?? 1500;
  const deadlineMs = options.deadlineMs ?? LOCK_TTL_SECONDS * 1000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  return async (ref: RepoRef, access?: RepoAccess) => {
    if (access && !options.cipher)
      throw new RemoteError('Repositórios privados ainda não estão disponíveis neste servidor.', 501);
    const slug = repoSlug(ref);
    const key = storeKey(slug, access?.scope);
    const started = now();
    if (await options.locks.acquire(lockId(key), LOCK_TTL_SECONDS)) {
      try {
        const event: WorkerEvent = { repo: slug };
        if (access && options.cipher) {
          event.scope = access.scope;
          event.token = await options.cipher.seal(await access.token(ref), tokenContext(access.scope, slug));
        }
        await options.invoke(event);
      } catch (error) {
        await options.locks.release(lockId(key));
        throw error;
      }
    }
    for (;;) {
      const analysis = await options.store.get(key);
      if (analysis) return analysis;
      const failure = await options.store.failure(key, started);
      if (failure) throw failure;
      if (now() - started >= deadlineMs) throw new RemoteError(`A análise de ${slug} demorou demais.`, 504);
      await sleep(pollMs);
    }
  };
}
