import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Pasta raiz do pacote structcraft (funciona rodando o fonte ou o build em dist/). */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if ((JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name === 'structcraft') return dir;
      } catch {
        // continua subindo
      }
    }
    dir = dirname(dir);
  }
  throw new Error('Raiz do pacote structcraft não encontrada');
}

/** HTML único da interface, gerado por `npm run build:app`. */
export function appTemplatePath(): string {
  return join(packageRoot(), 'dist', 'app', 'index.html');
}
