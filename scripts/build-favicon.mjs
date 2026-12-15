// Gera core/site/favicon.ts a partir de assets/brand/ (favicon.svg, favicon.ico e
// apple-touch-icon.png). O site online roda de um único arquivo empacotado, então os ícones
// vão embutidos no código. Rode depois de trocar qualquer um desses arquivos.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { log } from 'node:console';
import process from 'node:process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const brand = (name) => readFileSync(join(root, 'assets/brand', name));

const svg = brand('favicon.svg').toString('utf8').trim();
const ico = brand('favicon.ico').toString('base64');
const touch = brand('apple-touch-icon.png').toString('base64');

const out = `// Gerado por scripts/build-favicon.mjs a partir de assets/brand/. Não edite à mão.

/** Ícone do site em SVG (o mesmo de assets/brand/favicon.svg). */
export const FAVICON_SVG = ${JSON.stringify(svg)};

/** favicon.ico com 16, 32 e 48 px, em base64. */
export const FAVICON_ICO_BASE64 =
  ${JSON.stringify(ico)};

/** apple-touch-icon.png de 180 px, em base64. */
export const APPLE_TOUCH_ICON_BASE64 =
  ${JSON.stringify(touch)};
`;
const target = join(root, 'core/site/favicon.ts');
writeFileSync(target, out);
execFileSync(process.execPath, [join(root, 'node_modules/prettier/bin/prettier.cjs'), '--write', target], {
  stdio: 'ignore',
});
log('core/site/favicon.ts gerado');
