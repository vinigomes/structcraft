// Gera a extensão de um clique do Claude Desktop (dist/structcraft-<versão>.mcpb).
// Empacota o servidor MCP num único arquivo com todas as dependências; o Claude Desktop roda com o
// Node que ele mesmo traz. Requer `npm run build` antes (usa dist/core para listar as tools e dist/app
// para o relatório HTML).
import { execFileSync } from 'node:child_process';
import { error, log } from 'node:console';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

import { build } from 'esbuild';

const MCPB_CLI = '@anthropic-ai/mcpb@2.1.2';
const root = join(import.meta.dirname, '..');
const out = join(root, 'dist', 'mcpb');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

if (!existsSync(join(root, 'dist', 'core', 'commands', 'index.js'))) {
  error('Rode "npm run build" antes de gerar o .mcpb.');
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'server'), { recursive: true });

await build({
  entryPoints: [join(root, 'mcp', 'main.ts')],
  outfile: join(out, 'server', 'index.mjs'),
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

// core/version.ts e core/paths.ts procuram o package.json do structcraft acima do servidor.
writeFileSync(
  join(out, 'package.json'),
  `${JSON.stringify({ name: pkg.name, version: pkg.version, type: 'module', private: true }, null, 2)}\n`,
);
mkdirSync(join(out, 'dist', 'app'), { recursive: true });
copyFileSync(join(root, 'dist', 'app', 'index.html'), join(out, 'dist', 'app', 'index.html'));
copyFileSync(join(root, 'app', 'src-tauri', 'icons', 'icon.png'), join(out, 'icon.png'));
for (const f of ['LICENSE-MIT', 'LICENSE-APACHE']) copyFileSync(join(root, f), join(out, f));

// Manifesto: versão do package.json e lista de tools tirada do próprio registro de comandos.
const { createRegistry } = await import('../dist/core/commands/index.js');
const { toolName } = await import('../dist/mcp/server.js');
const manifest = JSON.parse(
  readFileSync(join(root, 'integrations', 'claude-desktop', 'manifest.json'), 'utf8'),
);
manifest.version = pkg.version;
manifest.tools = createRegistry()
  .list()
  .map((c) => ({ name: toolName(c.name), description: c.summary }));
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const file = join(root, 'dist', `structcraft-${pkg.version}.mcpb`);
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const mcpb = (...args) =>
  execFileSync(npx, ['-y', MCPB_CLI, ...args], { stdio: 'inherit', shell: process.platform === 'win32' });
mcpb('validate', join(out, 'manifest.json'));
mcpb('pack', out, file);
log(`\n${file} (${(statSync(file).size / 1024 / 1024).toFixed(1)} MB)`);
