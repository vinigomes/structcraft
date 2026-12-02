// Copia a versão do package.json para os arquivos das integrações de IA (registro de MCP,
// extensão do Claude Desktop e plugin do Claude Code, inclusive a versão que o npx do plugin
// roda). Roda sozinho no `npm version`.
import { readFileSync, writeFileSync } from 'node:fs';
import { log } from 'node:console';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

function update(rel, apply) {
  const file = join(root, rel);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  apply(data);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  log(`${rel} → ${version}`);
}

update('server.json', (d) => {
  d.version = version;
  for (const p of d.packages ?? []) if (p.identifier === 'structcraft') p.version = version;
});
update('integrations/claude-desktop/manifest.json', (d) => {
  d.version = version;
});
update('integrations/claude-code/.claude-plugin/plugin.json', (d) => {
  d.version = version;
});
update('integrations/claude-directory/.claude-plugin/plugin.json', (d) => {
  d.version = version;
});
// O diretório de plugins do Claude só aceita código que ele consegue conferir: fixa a versão do npx.
update('integrations/claude-code/.mcp.json', (d) => {
  const server = d.mcpServers.structcraft;
  server.args = server.args.map((a) => (a.startsWith('structcraft@') ? `structcraft@${version}` : a));
});
