import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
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

/**
 * Arquivo de entrada do CLI que está rodando agora. No CLI empacotado (app desktop) é o próprio
 * main.mjs, que contém tudo; no pacote compilado, dist/cli/main.js.
 */
export function cliEntryPath(): string {
  const self = fileURLToPath(import.meta.url);
  if (basename(self) === 'main.mjs') return self;
  return join(packageRoot(), 'dist', 'cli', 'main.js');
}
