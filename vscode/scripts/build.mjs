// Empacota a extensão: dist/extension.js (processo da extensão) e dist/worker.js (análise, com
// ts-morph e o núcleo do structcraft). Copia a interface do relatório para media/app.html.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const ext = join(here, '..');
const root = join(ext, '..');
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// 1. Interface (a mesma do `structcraft report`/`ui`).
const appHtml = join(root, 'dist', 'app', 'index.html');
if (!existsSync(appHtml) || process.env['REBUILD_APP'] === '1') {
  const { build: viteBuild } = await import('vite');
  await viteBuild({ configFile: join(root, 'app', 'vite.config.ts'), logLevel: 'warn' });
}
mkdirSync(join(ext, 'media'), { recursive: true });
copyFileSync(appHtml, join(ext, 'media', 'app.html'));

// 2. Licenças do repositório.
for (const name of ['LICENSE-MIT', 'LICENSE-APACHE']) copyFileSync(join(root, name), join(ext, name));

// 3. Código. core/version.ts lê o package.json em tempo de execução; no bundle vira constante.
const versionPlugin = {
  name: 'structcraft-version',
  setup(b) {
    b.onLoad({ filter: /[\\/]core[\\/]version\.ts$/ }, () => ({
      contents: `export const TOOL_NAME = ${JSON.stringify(rootPkg.name)};\nexport const TOOL_VERSION = ${JSON.stringify(rootPkg.version)};\n`,
      loader: 'ts',
    }));
  },
};

rmSync(join(ext, 'dist'), { recursive: true, force: true });
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'warning',
  sourcemap: false,
  minify: process.env['STRUCTCRAFT_MINIFY'] !== '0',
  // Só core/paths.ts usa import.meta.url, e apenas em funções que a extensão não chama.
  define: { 'import.meta.url': 'undefined' },
  plugins: [versionPlugin],
};
await build({
  ...common,
  entryPoints: [join(ext, 'src', 'extension.ts')],
  outfile: join(ext, 'dist', 'extension.js'),
  external: ['vscode'],
});
await build({
  ...common,
  entryPoints: [join(ext, 'src', 'worker.ts')],
  outfile: join(ext, 'dist', 'worker.js'),
});
