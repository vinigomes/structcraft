/** Páginas do login e da conta. Todo texto variável passa por `escapeHtml`. */

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--text:#1b1f24;--muted:#5b6470;--line:#d9dde3;--accent:#1f6feb}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--text:#e6e8eb;--muted:#9aa3ae;--line:#2a2f38;--accent:#4c8dff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:16px}
main{background:var(--card);border:1px solid var(--line);border-radius:12px;max-width:440px;width:100%;padding:28px}
h1{font-size:20px;margin:0 0 12px}p{margin:0 0 12px;color:var(--muted)}strong{color:var(--text)}
ul{margin:0 0 20px;padding-left:20px;color:var(--muted)}
a.button{display:block;text-align:center;background:var(--accent);color:#fff;text-decoration:none;padding:12px;border-radius:8px;font-weight:600;margin-bottom:10px}
a.secondary{display:block;text-align:center;color:var(--muted);padding:8px}
main.wide{max-width:640px;align-self:start}
form.search{display:flex;gap:8px;margin:0 0 16px}
input[type=search]{flex:1;min-width:0;font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text)}
button{font:inherit;padding:8px 14px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--text);cursor:pointer}
ol.repos{list-style:none;margin:0 0 16px;padding:0;border-top:1px solid var(--line)}
ol.repos li{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--line)}
ol.repos a{color:var(--accent);text-decoration:none;font-weight:600;overflow-wrap:anywhere}
small{color:var(--muted);white-space:nowrap}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;margin:0 0 12px}
.top h1{margin:0}`;

function page(title: string, body: string, extraHead = '', wide = false): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>${extraHead}<style>${STYLE}</style></head><body><main${wide ? ' class="wide"' : ''}>${body}</main></body></html>`;
}

export function consentPage(input: {
  clientName: string;
  redirectHost: string;
  continueUrl: string;
  denyUrl: string;
}): string {
  return page(
    'Conectar ao StructCraft',
    `<h1>Conectar ${escapeHtml(input.clientName)} ao StructCraft</h1>
<p><strong>${escapeHtml(input.clientName)}</strong> pede acesso à sua conta do StructCraft. Depois de conectar, você volta para <strong>${escapeHtml(input.redirectHost)}</strong>.</p>
<ul>
<li>Ler a estrutura dos repositórios em que você instalar o app do StructCraft no GitHub.</li>
<li>Nada é alterado no GitHub, e o código não fica guardado: só o resultado da análise.</li>
</ul>
<a class="button" href="${escapeHtml(input.continueUrl)}">Continuar com GitHub</a>
<a class="secondary" href="${escapeHtml(input.denyUrl)}">Cancelar</a>`,
  );
}

export function errorPage(message: string): string {
  return page('StructCraft', `<h1>Não deu para conectar</h1><p>${escapeHtml(message)}</p>`);
}

/** Página da conta sem sessão: um botão para entrar com o GitHub. */
export function accountLoginPage(enterUrl: string): string {
  return page(
    'Sua conta no StructCraft',
    `<h1>Sua conta no StructCraft</h1>
<p>Entre com o GitHub para ver os repositórios em que o app do StructCraft está instalado e abrir a análise de cada um.</p>
<ul>
<li>Nada é alterado no GitHub, e o código não fica guardado: só o resultado da análise.</li>
</ul>
<a class="button" href="${escapeHtml(enterUrl)}">Entrar com GitHub</a>`,
  );
}

export interface AccountPageRepo {
  repo: string;
  private: boolean;
  defaultBranch: string;
}

export function accountPage(input: {
  login: string;
  repos: readonly AccountPageRepo[];
  filter: string;
  truncated: boolean;
  openUrl: (repo: string) => string;
  installUrl?: string;
  logoutUrl: string;
}): string {
  const items = input.repos
    .map(
      (r) =>
        `<li><a href="${escapeHtml(input.openUrl(r.repo))}">${escapeHtml(r.repo)}</a><small>${r.private ? 'privado' : 'público'} · ${escapeHtml(r.defaultBranch)}</small></li>`,
    )
    .join('');
  const empty = input.filter
    ? `<p>Nenhum repositório com “${escapeHtml(input.filter)}” no nome.</p>`
    : '<p>O app do StructCraft ainda não está instalado em nenhum repositório.</p>';
  const install = input.installUrl
    ? `<a class="secondary" href="${escapeHtml(input.installUrl)}">Escolher os repositórios no GitHub</a>`
    : '';
  return page(
    'Sua conta no StructCraft',
    `<div class="top"><h1>Seus repositórios</h1><form method="post" action="${escapeHtml(input.logoutUrl)}"><button type="submit">Sair</button></form></div>
<p>Conectado ao GitHub como <strong>${escapeHtml(input.login)}</strong>. Escolha um repositório para abrir a análise.</p>
<form class="search" method="get" action=""><input type="search" name="q" maxlength="100" value="${escapeHtml(input.filter)}" placeholder="Filtrar por nome" aria-label="Filtrar por nome"><button type="submit">Filtrar</button></form>
${input.repos.length > 0 ? `<ol class="repos">${items}</ol>` : empty}
${input.truncated ? '<p>A lista foi cortada. Use o filtro para achar um repositório.</p>' : ''}
${install}`,
    '',
    true,
  );
}

/** Análise em andamento: a página se recarrega sozinha, sem script. */
export function progressPage(repo: string, accountUrl: string): string {
  return page(
    'Analisando…',
    `<h1>Analisando ${escapeHtml(repo)}</h1>
<p>A primeira análise de um repositório leva alguns segundos. Esta página se atualiza sozinha.</p>
<a class="secondary" href="${escapeHtml(accountUrl)}">Voltar para a lista</a>`,
    '<meta http-equiv="refresh" content="5">',
  );
}

export function accountErrorPage(message: string, accountUrl: string): string {
  return page(
    'StructCraft',
    `<h1>Não deu para abrir a análise</h1><p>${escapeHtml(message)}</p><a class="secondary" href="${escapeHtml(accountUrl)}">Voltar para a lista</a>`,
  );
}

/** Cabeçalhos das páginas do login: nada de script, nada de iframe (contra clickjacking). */
export const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
} as const;

/** Página da conta: igual, mas os formulários (filtro e sair) podem ir para o próprio site. */
export const ACCOUNT_PAGE_HEADERS = {
  ...PAGE_HEADERS,
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'",
} as const;
