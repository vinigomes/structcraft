import { parentPort, workerData } from 'node:worker_threads';

import { redactUrl } from '../../core/security/redact.js';
import { analyze } from './analysis.js';

/** Roda a análise fora do processo da extensão, para não travar o editor em repos grandes. */
const { target } = workerData as { target: string };

analyze(target).then(
  (result) => {
    parentPort?.postMessage({ ok: true, result });
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    parentPort?.postMessage({ ok: false, error: redactUrl(message) });
  },
);
