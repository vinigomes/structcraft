import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { APPLE_TOUCH_ICON_BASE64, FAVICON_ICO_BASE64, FAVICON_SVG } from '../../core/site/favicon.js';
import { FAVICON_DATA_URI, faviconLinks, iconFile } from '../../core/site/icons.js';
import { renderLanding, renderLoading } from '../../core/site/landing.js';
import { accountLoginPage } from '../../mcp/auth/pages.js';

const BRAND = join(import.meta.dirname, '..', '..', 'assets', 'brand');
const brand = (name: string) => readFileSync(join(BRAND, name));

describe('ícones do site', () => {
  it('o módulo gerado bate com assets/brand (rode scripts/build-favicon.mjs se mudar)', () => {
    expect(FAVICON_SVG).toBe(brand('favicon.svg').toString('utf8').trim());
    expect(Buffer.from(FAVICON_ICO_BASE64, 'base64').equals(brand('favicon.ico'))).toBe(true);
    expect(Buffer.from(APPLE_TOUCH_ICON_BASE64, 'base64').equals(brand('apple-touch-icon.png'))).toBe(true);
  });

  it('só os três caminhos de ícone são servidos', () => {
    expect(iconFile('/favicon.ico')?.type).toBe('image/x-icon');
    expect(iconFile('/favicon.svg')?.type).toBe('image/svg+xml');
    expect(iconFile('/apple-touch-icon.png')?.type).toBe('image/png');
    expect(iconFile('/toString')).toBeUndefined();
    expect(iconFile('/favicon.png')).toBeUndefined();
  });

  it('todas as páginas do site trazem o favicon', () => {
    const landing = renderLanding({ serviceUrl: '', version: '0.0.0', repoUrl: 'https://example.com' });
    expect(landing).toContain(faviconLinks());
    expect(landing).not.toContain('href="data:,"');
    expect(renderLoading('a/b', '/r/a/b', '/api/analyze')).toContain('href="/favicon.svg"');
    expect(accountLoginPage('/conta/entrar')).toContain('href="/apple-touch-icon.png"');
  });

  it('o site estático usa caminhos relativos', () => {
    const html = renderLanding({
      serviceUrl: '',
      version: '0.0.0',
      repoUrl: 'https://example.com',
      assetBase: '',
    });
    expect(html).toContain('href="favicon.ico"');
    expect(html).not.toContain('href="/favicon.ico"');
  });

  it('a interface (arquivo único) usa o SVG embutido', () => {
    const app = readFileSync(join(import.meta.dirname, '..', '..', 'app', 'index.html'), 'utf8');
    expect(app).toContain(`href="${FAVICON_DATA_URI}"`);
  });
});
