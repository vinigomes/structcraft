import { describe, expect, it } from 'vitest';
import { renderLanding } from '../../core/site/landing.js';

const base = {
  serviceUrl: 'https://structcraft.dev',
  version: '0.0.0',
  repoUrl: 'https://github.com/vinigomes/structcraft',
};

describe('renderLanding', () => {
  it('sem login, mantém o online só para repositórios públicos', () => {
    const html = renderLanding(base);
    expect(html).toContain('Online só para repositórios públicos');
    expect(html).toContain('Repositório privado? Rode na sua máquina');
    expect(html).not.toContain('id="privados"');
  });

  it('com accountUrl mas sem sites de login, continua como antes', () => {
    const html = renderLanding({ ...base, accountUrl: '/conta' });
    expect(html).toContain('Online só para repositórios públicos');
    expect(html).not.toContain('id="privados"');
  });

  it('com login no GitHub e no GitLab, explica como analisar repositórios privados', () => {
    const html = renderLanding({ ...base, accountUrl: '/conta', loginSites: ['GitHub', 'GitLab'] });
    expect(html).not.toContain('Online só para repositórios públicos');
    expect(html).not.toContain('servidor gratuito');
    expect(html).toContain('id="privados"');
    expect(html).toContain('href="#privados"');
    expect(html).toContain('Entre com o GitHub ou GitLab');
    expect(html).toContain('repositórios privados do GitHub ou GitLab');
    expect(html).toContain('Escolher os repositórios no GitHub');
    expect(html).toContain('O código é baixado só para a análise e não fica guardado.');
    expect(html).toContain('públicos e privados (GitHub e GitLab)');
  });

  it('com três sites, lista todos', () => {
    const html = renderLanding({
      ...base,
      accountUrl: '/conta',
      loginSites: ['GitHub', 'GitLab', 'Bitbucket'],
    });
    expect(html).toContain('Entre com o GitHub, GitLab ou Bitbucket');
  });

  it('é determinística', () => {
    const o = { ...base, accountUrl: '/conta', loginSites: ['GitHub', 'GitLab'] };
    expect(renderLanding(o)).toBe(renderLanding(o));
  });
});
