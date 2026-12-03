import {
  parseRepo,
  RemoteError,
  ACCOUNT_SCOPE_PREFIX,
  repoSlug,
  runAnalysisJob,
  storeKey,
  type JobOptions,
  type RepoAccess,
  type RepoRef,
  type StoredAnalysis,
} from '../../core/remote/github.js';
import { redactUrl } from '../../core/security/redact.js';
import { lockId } from './lambda-job.js';
import { tokenContext, type LockTable, type TokenCipher, type WorkerEvent } from './ports.js';
import type { BlobResultStore } from './result-store.js';

export interface WorkerDeps {
  store: BlobResultStore;
  locks: LockTable;
  job?: (ref: RepoRef, options: JobOptions, access?: RepoAccess) => Promise<StoredAnalysis>;
  /** Abre o token de repositório privado. Sem ela, evento com token é recusado. */
  cipher?: TokenCipher;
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
  let scope: string | undefined;
  try {
    ref = parseRepo(repoOf(event));
    scope = scopeOf(event);
  } catch (error) {
    const status = error instanceof RemoteError ? error.status : 400;
    log(metricLine(now(), { AnalysisFailures: 1 }));
    return { ok: false, status };
  }

  const slug = repoSlug(ref);
  const key = storeKey(slug, scope);
  const job = deps.job ?? runAnalysisJob;
  try {
    const access = scope ? await accessFor(event, scope, slug, deps.cipher) : undefined;
    const analysis = await job(ref, deps.jobOptions ?? {}, access);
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
    await deps.store.recordFailure(key, { message, status, at: now() });
    log(metricLine(now(), { AnalysisFailures: 1 }));
    return { ok: false, status };
  } finally {
    await deps.locks.release(lockId(key));
  }
}

const SCOPE_PATTERN = new RegExp(`^${ACCOUNT_SCOPE_PREFIX}[A-Za-z0-9_-]{1,64}$`);

/** Conta do pedido, se houver; só o formato `acct:<id>` é aceito. */
function scopeOf(event: unknown): string | undefined {
  const scope = (event as Partial<WorkerEvent> | null)?.scope;
  if (scope === undefined) return undefined;
  if (typeof scope !== 'string' || !SCOPE_PATTERN.test(scope)) throw new RemoteError('Conta inválida.', 400);
  return scope;
}

/** Abre o token só para a conta e o repositório para os quais ele foi cifrado. */
async function accessFor(
  event: unknown,
  scope: string,
  slug: string,
  cipher: TokenCipher | undefined,
): Promise<RepoAccess> {
  const sealed = (event as Partial<WorkerEvent> | null)?.token;
  if (typeof sealed !== 'string' || !cipher)
    throw new RemoteError('Repositórios privados ainda não estão disponíveis neste servidor.', 501);
  let token: string;
  try {
    token = await cipher.open(sealed, tokenContext(scope, slug));
  } catch {
    throw new RemoteError('Não foi possível usar a conexão com o GitHub. Conecte de novo.', 401);
  }
  return {
    scope,
    token: () => Promise.resolve(token),
    // quem pediu já conferiu; aqui o próprio clone falha se o acesso tiver caído
    canRead: () => Promise.resolve(true),
  };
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
