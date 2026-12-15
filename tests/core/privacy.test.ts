import { describe, expect, it } from 'vitest';

import { faviconLinks } from '../../core/site/icons.js';
import { renderLanding } from '../../core/site/landing.js';
import { PRIVACY_EFFECTIVE_DATE, renderPrivacy } from '../../core/site/privacy.js';

const repoUrl = 'https://github.com/vinigomes/structcraft';

describe('renderPrivacy', () => {
  it('traz data de vigência, responsável e contato pelas issues', () => {
    const html = renderPrivacy({ repoUrl });
    expect(html).toContain('<html lang="en">');
    expect(html).toContain(`Effective ${PRIVACY_EFFECTIVE_DATE}`);
    expect(PRIVACY_EFFECTIVE_DATE).toBe('December 15, 2026');
    expect(html).toContain('Vinícius Roggia Gomes');
    expect(html).toContain(`href="${repoUrl}/issues"`);
    expect(html).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });

  it('descreve o que o serviço faz com o código e os dados', () => {
    const html = renderPrivacy({ repoUrl });
    expect(html).toContain('deleted when the job ends');
    expect(html).toContain('__Host-sc_session');
    expect(html).toContain('__Host-sc_login');
    expect(html).toContain('us-east-1');
    expect(html).toContain('not used to train AI models');
  });

  it('usa o favicon e caminhos relativos no site estático', () => {
    expect(renderPrivacy({ repoUrl })).toContain(faviconLinks());
    const html = renderPrivacy({ repoUrl, homeUrl: 'index.html', assetBase: '' });
    expect(html).toContain('href="favicon.ico"');
    expect(html).toContain('href="index.html"');
  });

  it('a página inicial aponta para a política no rodapé', () => {
    const base = { serviceUrl: '', version: '0.0.0', repoUrl };
    expect(renderLanding(base)).toContain('<a href="/privacy">Privacidade</a>');
    expect(renderLanding({ ...base, privacyUrl: 'privacy.html' })).toContain('href="privacy.html"');
  });

  it('é determinística', () => {
    expect(renderPrivacy({ repoUrl })).toBe(renderPrivacy({ repoUrl }));
  });
});
