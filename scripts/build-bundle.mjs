// Empacota o CLI num único arquivo ESM com todas as dependências (ts-morph, zod, commander…).
// É o que o app desktop leva no instalador: roda com qualquer Node 22+, sem node_modules.
import { build } from 'esbuild';

await build({
  entryPoints: ['cli/main.ts'],
  outfile: 'dist/bundle/main.mjs',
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
