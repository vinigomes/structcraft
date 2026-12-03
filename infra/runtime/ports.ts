/**
 * Interfaces mínimas que o runtime na AWS usa. As implementações reais (S3, DynamoDB,
 * Lambda) ficam em aws.ts; os testes usam versões em memória.
 */

/** Objetos de texto por chave (S3). */
export interface BlobStore {
  get(key: string): Promise<string | undefined>;
  put(key: string, body: string): Promise<void>;
}

/** Trava com prazo (DynamoDB com TTL): evita duas análises do mesmo repositório ao mesmo tempo. */
export interface LockTable {
  /** true se pegou a trava; false se outra análise ainda está com ela. */
  acquire(id: string, ttlSeconds: number): Promise<boolean>;
  release(id: string): Promise<void>;
}

/** Dispara a Lambda de análise sem esperar a resposta. */
export type InvokeWorker = (event: WorkerEvent) => Promise<void>;

/**
 * O que a Lambda de análise recebe: o repositório, no formato de `repoSlug` ("dono/repo[@ref]",
 * "gitlab.com/grupo/projeto[@ref]" ou "bitbucket.org/ws/repo[@ref]"), e, para repositório privado,
 * a conta dona do resultado e o token da pessoa no site do repositório, cifrado para ela.
 */
export interface WorkerEvent {
  repo: string;
  /** Conta (`acct:<id>`) que pediu; o resultado fica só nela. */
  scope?: string;
  /** Token da pessoa (GitHub ou GitLab), cifrado com `TokenCipher` e amarrado à conta e ao repositório. */
  token?: string;
}

/**
 * Cifra o token do GitHub no caminho entre as Lambdas (KMS na AWS). O contexto entra na cifra:
 * o token só abre para a mesma conta e o mesmo repositório.
 */
export interface TokenCipher {
  seal(token: string, context: Record<string, string>): Promise<string>;
  open(sealed: string, context: Record<string, string>): Promise<string>;
}

/** Contexto da cifra do token: conta e repositório do pedido. */
export const tokenContext = (scope: string, repo: string): Record<string, string> => ({
  purpose: 'structcraft-clone',
  scope,
  repo,
});
