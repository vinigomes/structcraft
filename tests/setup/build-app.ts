import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { build } from 'vite';

/** Garante o HTML da interface antes dos testes de relatório/ui (compila uma vez se faltar). */
export default async function setup(): Promise<void> {
  const root = join(import.meta.dirname, '..', '..');
  if (existsSync(join(root, 'dist', 'app', 'index.html')) && process.env['REBUILD_APP'] !== '1') return;
  await build({ configFile: join(root, 'app', 'vite.config.ts'), logLevel: 'warn' });
}
