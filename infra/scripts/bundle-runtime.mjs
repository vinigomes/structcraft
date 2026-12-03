// Empacota as entradas das Lambdas (web e análise) em arquivos ESM únicos, com o structcraft e o
// SDK da AWS dentro. Ficam em dist/cli/ para achar dist/app/index.html e o package.json como o CLI.
import { build } from 'esbuild';

await build({
  entryPoints: { web: 'infra/runtime/web.ts', worker: 'infra/runtime/worker.ts' },
  outdir: 'dist/cli',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
  // Dependências CommonJS (TypeScript) esperam require/__filename/__dirname.
  banner: {
    js: [
      "import { createRequire as __scCreateRequire } from 'node:module';",
      "import { fileURLToPath as __scToPath } from 'node:url';",
      "import { dirname as __scDirname } from 'node:path';",
      'const require = __scCreateRequire(import.meta.url);',
      'const __filename = __scToPath(import.meta.url);',
      'const __dirname = __scDirname(__filename);',
    ].join(' '),
  },
});
