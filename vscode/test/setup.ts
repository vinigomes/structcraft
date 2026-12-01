import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Os testes da extensão usam o worker empacotado (dist/worker.js) e a interface (media/app.html). */
export default function setup(): void {
  const root = join(import.meta.dirname, '..');
  const built = existsSync(join(root, 'dist', 'worker.js')) && existsSync(join(root, 'media', 'app.html'));
  if (built && process.env['REBUILD_EXTENSION'] !== '1') return;
  execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });
}
