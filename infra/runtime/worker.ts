/**
 * Entrada da Lambda de análise. O AWS Lambda Web Adapter entrega cada evento num POST em
 * /events; a resposta vira o resultado da invocação (que ninguém espera).
 */
import { createServer } from 'node:http';
import { join } from 'node:path';

import { dynamoLockTable, kmsTokenCipher, requiredEnv, s3BlobStore } from './aws.js';
import { BlobResultStore } from './result-store.js';
import { handleWorkerEvent } from './worker-handler.js';

const store = new BlobResultStore(s3BlobStore(requiredEnv('STRUCTCRAFT_RESULTS_BUCKET')), { ttlMs: 0 });
const locks = dynamoLockTable(requiredEnv('STRUCTCRAFT_LOCKS_TABLE'));
const cipher = kmsTokenCipher(requiredEnv('STRUCTCRAFT_KEY_ID'));
const workRoot = join(process.env['TMPDIR'] ?? '/tmp', 'structcraft-jobs');

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    return;
  }
  if (req.method !== 'POST' || req.url !== '/events') {
    res.writeHead(404).end();
    return;
  }
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    let event: unknown = null;
    try {
      event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      // evento inválido: handleWorkerEvent responde 400
    }
    void handleWorkerEvent(event, { store, locks, cipher, jobOptions: { workRoot } })
      .catch(() => ({ ok: false, status: 500 }))
      .then((result) => {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      });
  });
});

server.listen(Number(process.env['PORT'] ?? 8080), process.env['STRUCTCRAFT_HOST'] ?? '127.0.0.1');
