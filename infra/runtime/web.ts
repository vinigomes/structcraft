/**
 * Entrada da Lambda web: o `structcraft serve` de sempre (MCP, interface, páginas), atrás do
 * AWS Lambda Web Adapter. As análises rodam na Lambda de análise e o resultado fica no S3.
 */
import { startServe } from '../../cli/serve.js';
import { dynamoLockTable, lambdaInvoker, requiredEnv, s3BlobStore } from './aws.js';
import { createLambdaJob } from './lambda-job.js';
import { BlobResultStore } from './result-store.js';

const ttlMs = Number(process.env['STRUCTCRAFT_RESULT_TTL_MS'] ?? 30 * 60_000);
const store = new BlobResultStore(s3BlobStore(requiredEnv('STRUCTCRAFT_RESULTS_BUCKET')), {
  ttlMs,
  readOnly: true,
});
const job = createLambdaJob({
  store,
  locks: dynamoLockTable(requiredEnv('STRUCTCRAFT_LOCKS_TABLE')),
  invoke: lambdaInvoker(requiredEnv('STRUCTCRAFT_WORKER_FUNCTION')),
});

const publicUrl = process.env['STRUCTCRAFT_PUBLIC_URL'] ?? '';
const running = await startServe({
  port: Number(process.env['PORT'] ?? 8080),
  // O adaptador da Lambda fala com 127.0.0.1; fora dela (teste em contêiner) use 0.0.0.0.
  host: process.env['STRUCTCRAFT_HOST'] ?? '127.0.0.1',
  ...(publicUrl ? { publicUrl } : {}),
  job,
  store,
});
console.log(`StructCraft online em ${running.url}`);
