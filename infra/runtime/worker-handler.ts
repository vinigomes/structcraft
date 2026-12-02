import {
  parseRepo,
  RemoteError,
  repoSlug,
  runAnalysisJob,
  type JobOptions,
  type RepoRef,
  type StoredAnalysis,
} from '../../core/remote/github.js';
import { redactUrl } from '../../core/security/redact.js';
import { lockId } from './lambda-job.js';
import type { LockTable, WorkerEvent } from './ports.js';
import type { BlobResultStore } from './result-store.js';

export interface WorkerDeps {
  store: BlobResultStore;
  locks: LockTable;
  job?: (ref: RepoRef, options: JobOptions) => Promise<StoredAnalysis>;
  jobOptions?: JobOptions;
  now?: () => number;
  /** Métricas em formato EMF do CloudWatch (uma linha JSON no log). */
  log?: (line: string) => void;
}

export interface WorkerResult {
  ok: boolean;
  status: number;
}

/**
 * O que a Lambda de análise faz com cada evento: valida o repositório, roda o job (clona,
 * varre, apaga), grava o resultado ou a falha e solta a trava. Nunca lança: a Lambda é
 * disparada sem espera e sem novas tentativas.
 */
export async function handleWorkerEvent(event: unknown, deps: WorkerDeps): Promise<WorkerResult> {
  const now = deps.now ?? Date.now;
  const log =
    deps.log ??
    ((line: string) => {
      console.log(line);
    });
  const started = now();

  let ref: RepoRef;
  try {
    ref = parseRepo(repoOf(event));
  } catch (error) {
    const status = error instanceof RemoteError ? error.status : 400;
    log(metricLine(now(), { AnalysisFailures: 1 }));
    return { ok: false, status };
  }

  const slug = repoSlug(ref);
  const job = deps.job ?? runAnalysisJob;
  try {
    const analysis = await job(ref, deps.jobOptions ?? {});
    await deps.store.put(analysis);
    log(
      metricLine(now(), {
        Analyses: 1,
        AnalysisSeconds: (now() - started) / 1000,
        AnalyzedFiles: analysis.files,
      }),
    );
    return { ok: true, status: 200 };
  } catch (error) {
    const remote = error instanceof RemoteError;
    const status = remote ? error.status : 500;
    const message = remote ? redactUrl(error.message) : `Falha ao analisar ${slug}.`;
    await deps.store.recordFailure(slug, { message, status, at: now() });
    log(metricLine(now(), { AnalysisFailures: 1 }));
    return { ok: false, status };
  } finally {
    await deps.locks.release(lockId(slug));
  }
}

function repoOf(event: unknown): string {
  const repo = (event as Partial<WorkerEvent> | null)?.repo;
  if (typeof repo !== 'string') throw new RemoteError('Evento sem repositório.', 400);
  // "dono/repo@ref" → URL com /tree/, que é o que parseRepo aceita com ref.
  const at = repo.indexOf('@');
  return at < 0 ? repo : `https://github.com/${repo.slice(0, at)}/tree/${repo.slice(at + 1)}`;
}

/** Linha no Embedded Metric Format: o CloudWatch vira métrica sem chamada de API. */
export function metricLine(timestamp: number, values: Record<string, number>): string {
  const units: Record<string, string> = { AnalysisSeconds: 'Seconds' };
  return JSON.stringify({
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Namespace: 'StructCraft',
          Dimensions: [[]],
          Metrics: Object.keys(values).map((name) => ({ Name: name, Unit: units[name] ?? 'Count' })),
        },
      ],
    },
    ...values,
  });
}
