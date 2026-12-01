import { Worker } from 'node:worker_threads';

import type { AnalysisResult } from './analysis.js';

type WorkerReply = { ok: true; result: AnalysisResult } | { ok: false; error: string };

/** Roda a análise num worker_thread (o bundle `dist/worker.js`) e devolve o resultado. */
export function runInWorker(workerPath: string, target: string): Promise<AnalysisResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: { target } });
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
      void worker.terminate();
    };
    worker.once('message', (reply: WorkerReply) => {
      settle(() => {
        if (reply.ok) resolve(reply.result);
        else reject(new Error(reply.error));
      });
    });
    worker.once('error', (error: unknown) => {
      settle(() => {
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
    worker.once('exit', (code) => {
      settle(() => {
        reject(new Error(`A análise terminou sem resultado (código ${String(code)})`));
      });
    });
  });
}
