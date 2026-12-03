import {
  ACCOUNT_SCOPE_PREFIX,
  RemoteError,
  storeKeyOf,
  type ResultStore,
  type StoredAnalysis,
} from '../../core/remote/github.js';
import type { BlobStore } from './ports.js';

/** Resultados de repositórios públicos ficam sob este prefixo (a regra de ciclo de vida do S3 usa o mesmo). */
export const RESULTS_PREFIX = 'public/';
/** Falhas de análise ficam sob este prefixo, por pouco tempo, para quem está esperando o resultado. */
export const ERRORS_PREFIX = 'errors/';

/** Resultados de uma conta ficam sob este prefixo, separados dos públicos. */
export const ACCOUNTS_PREFIX = 'accounts/';

/** Objeto do S3 para a chave de `storeKey()`: `acct:<id>/<slug>` vai para `accounts/<id>/<slug>.json`. */
export const resultKey = (key: string): string =>
  key.startsWith(ACCOUNT_SCOPE_PREFIX)
    ? `${ACCOUNTS_PREFIX}${key.slice(ACCOUNT_SCOPE_PREFIX.length)}.json`
    : `${RESULTS_PREFIX}${key}.json`;
/** Falha guardada para a chave de `storeKey()`; a de uma conta fica em `errors/accounts/<id>/`. */
export const errorKey = (key: string): string =>
  key.startsWith(ACCOUNT_SCOPE_PREFIX)
    ? `${ERRORS_PREFIX}${ACCOUNTS_PREFIX}${key.slice(ACCOUNT_SCOPE_PREFIX.length)}.json`
    : `${ERRORS_PREFIX}${key}.json`;

export interface StoredError {
  message: string;
  status: number;
  at: number;
}

export interface BlobResultStoreOptions {
  /** Depois disso o resultado guardado deixa de valer e o repositório é analisado de novo. */
  ttlMs: number;
  /** A Lambda web só lê: quem grava é a Lambda de análise. */
  readOnly?: boolean;
  now?: () => number;
}

/**
 * `ResultStore` sobre um `BlobStore` (S3). Guarda só o resultado derivado da análise, em JSON,
 * nunca o código. O resultado vence depois de `ttlMs`, como o cache em memória de antes.
 */
export class BlobResultStore implements ResultStore {
  private readonly now: () => number;

  constructor(
    private readonly blobs: BlobStore,
    private readonly options: BlobResultStoreOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  async get(key: string): Promise<StoredAnalysis | undefined> {
    const body = await this.blobs.get(resultKey(key));
    if (body === undefined) return undefined;
    const parsed = parseAnalysis(body);
    if (!parsed || storeKeyOf(parsed) !== key) return undefined;
    if (this.now() - parsed.analyzedAt > this.options.ttlMs) return undefined;
    return parsed;
  }

  async put(analysis: StoredAnalysis): Promise<void> {
    if (this.options.readOnly) return;
    await this.blobs.put(resultKey(storeKeyOf(analysis)), JSON.stringify(analysis));
  }

  /** Falha registrada para esse repositório depois de `since`, se houver. */
  async failure(key: string, since: number): Promise<RemoteError | undefined> {
    const body = await this.blobs.get(errorKey(key));
    if (body === undefined) return undefined;
    const parsed = parseError(body);
    if (!parsed || parsed.at < since) return undefined;
    return new RemoteError(parsed.message, parsed.status);
  }

  async recordFailure(key: string, error: StoredError): Promise<void> {
    await this.blobs.put(errorKey(key), JSON.stringify(error));
  }
}

function parseAnalysis(body: string): StoredAnalysis | undefined {
  try {
    const value = JSON.parse(body) as Partial<StoredAnalysis> | null;
    if (
      value?.schemaVersion !== 1 ||
      typeof value.key !== 'string' ||
      typeof value.analyzedAt !== 'number' ||
      typeof value.model !== 'object'
    )
      return undefined;
    return value as StoredAnalysis;
  } catch {
    return undefined;
  }
}

function parseError(body: string): StoredError | undefined {
  try {
    const value = JSON.parse(body) as Partial<StoredError> | null;
    if (
      typeof value?.message !== 'string' ||
      typeof value.status !== 'number' ||
      typeof value.at !== 'number'
    )
      return undefined;
    return { message: value.message, status: value.status, at: value.at };
  } catch {
    return undefined;
  }
}
