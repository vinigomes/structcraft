import {
  RemoteError,
  repoSlug,
  type AnalysisJob,
  type RepoAccess,
  type RepoRef,
} from '../../core/remote/github.js';
import type { InvokeWorker, LockTable } from './ports.js';
import type { BlobResultStore } from './result-store.js';

/** A Lambda de análise vai até 15 minutos; a trava dura um pouco mais e some sozinha se ela morrer. */
export const LOCK_TTL_SECONDS = 16 * 60;

export interface LambdaJobOptions {
  store: BlobResultStore;
  locks: LockTable;
  invoke: InvokeWorker;
  /** Intervalo entre leituras do resultado. */
  pollMs?: number;
  /** Quanto esperar o resultado antes de desistir. */
  deadlineMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export const lockId = (slug: string): string => `job#${slug}`;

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
    // o token da pessoa ainda não viaja até a Lambda de análise: só repositórios públicos aqui
    if (access)
      throw new RemoteError('Repositórios privados ainda não estão disponíveis neste servidor.', 501);
    const slug = repoSlug(ref);
    const started = now();
    if (await options.locks.acquire(lockId(slug), LOCK_TTL_SECONDS)) {
      try {
        await options.invoke({ repo: slug });
      } catch (error) {
        await options.locks.release(lockId(slug));
        throw error;
      }
    }
    for (;;) {
      const analysis = await options.store.get(slug);
      if (analysis) return analysis;
      const failure = await options.store.failure(slug, started);
      if (failure) throw failure;
      if (now() - started >= deadlineMs) throw new RemoteError(`A análise de ${slug} demorou demais.`, 504);
      await sleep(pollMs);
    }
  };
}
