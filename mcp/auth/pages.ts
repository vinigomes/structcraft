/** Páginas do login: consentimento e erro. Todo texto variável passa por `escapeHtml`. */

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
a.secondary{display:block;text-align:center;color:var(--muted);padding:8px}`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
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
