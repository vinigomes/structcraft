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

/** O que a Lambda de análise recebe: só o repositório, no formato "dono/repo[@ref]". */
export interface WorkerEvent {
  repo: string;
}
