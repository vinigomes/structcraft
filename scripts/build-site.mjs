// Gera o site estático (GitHub Pages) em site/: landing + demonstração interativa.
// Requer `npm run build` antes. URL do serviço online via STRUCTCRAFT_SERVICE_URL.
import { execFileSync } from 'node:child_process';
import { log } from 'node:console';
import process from 'node:process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'site');
const { renderLanding } = await import(join(root, 'dist/core/site/landing.js'));
const { renderPrivacy } = await import(join(root, 'dist/core/site/privacy.js'));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
execFileSync(
  process.execPath,
  [join(root, 'dist/cli/main.js'), 'report', join(root, 'fixtures/layers'), '--out', join(out, 'demo.html')],
  { stdio: 'inherit' },
);
writeFileSync(
  join(out, 'index.html'),
  renderLanding({
    serviceUrl: process.env.STRUCTCRAFT_SERVICE_URL ?? 'https://structcraft.onrender.com',
    version,
    repoUrl: 'https://github.com/vinigomes/structcraft',
    demoUrl: 'demo.html',
    assetBase: '',
    privacyUrl: 'privacy.html',
  }),
);
writeFileSync(
  join(out, 'privacy.html'),
  renderPrivacy({ repoUrl: 'https://github.com/vinigomes/structcraft', homeUrl: 'index.html', assetBase: '' }),
);
for (const name of ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png'])
  copyFileSync(join(root, 'assets/brand', name), join(out, name));
writeFileSync(join(out, '.nojekyll'), '');
log(`site gerado em ${out}`);
