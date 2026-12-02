import { PAYLOAD_PLACEHOLDER, serializePayload, type UiPayload } from '../../core/model/payload.js';

/**
 * Monta o HTML do painel a partir da mesma interface do relatório (`dist/app/index.html`).
 * A interface no modo "live" conversa com /api/*; dentro do VS Code não há servidor, então
 * um shim troca o fetch dessas rotas por mensagens para a extensão (postMessage).
 */

export const APP_SCRIPT_TAG = '<script type="module" crossorigin>';
const DATA_SCRIPT_TAG = '<script id="structcraft-data"';

export interface WebviewHtmlOptions {
  nonce: string;
  /** webview.cspSource */
  cspSource: string;
}

/** Roda antes da interface: encaminha fetch('/api/...') para a extensão. */
export const FETCH_SHIM = `(function () {
  var vscode = acquireVsCodeApi();
  var seq = 0;
  var pending = new Map();
  window.addEventListener('message', function (event) {
    var m = event.data;
    if (!m || m.type !== 'structcraft:response') return;
    var resolve = pending.get(m.id);
    if (!resolve) return;
    pending.delete(m.id);
    var body = m.status === 204 || m.body === undefined ? null : m.body;
    resolve(new Response(body, { status: m.status, headers: { 'content-type': m.contentType || 'text/plain' } }));
  });
  var originalFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.indexOf('/api/') !== 0) return originalFetch(input, init);
    return new Promise(function (resolve) {
      var id = ++seq;
      pending.set(id, resolve);
      vscode.postMessage({
        type: 'structcraft:request',
        id: id,
        method: (init && init.method) || 'GET',
        path: url,
        body: init && typeof init.body === 'string' ? init.body : undefined
      });
    });
  };
})();`;

/**
 * Roda logo após abrir o <body>: traduz a classe que o VS Code põe no body (vscode-light,
 * vscode-dark, vscode-high-contrast, vscode-high-contrast-light) para data-theme no <html>, e
 * acompanha a troca de tema ao vivo. Sem classe reconhecida, fica no escuro.
 */
export const THEME_SCRIPT = `(function () {
  var root = document.documentElement;
  var body = document.body;
  function kind() {
    var c = body.classList;
    if (c.contains('vscode-high-contrast-light')) return 'hc-light';
    if (c.contains('vscode-high-contrast')) return 'hc-dark';
    if (c.contains('vscode-light')) return 'light';
    return 'dark';
  }
  function apply() {
    var k = kind();
    if (root.getAttribute('data-theme') !== k) root.setAttribute('data-theme', k);
  }
  root.setAttribute('data-host', 'vscode');
  apply();
  new MutationObserver(apply).observe(body, { attributes: true, attributeFilter: ['class'] });
})();`;

export function contentSecurityPolicy(opts: WebviewHtmlOptions): string {
  return [
    "default-src 'none'",
    `img-src ${opts.cspSource} data: blob:`,
    `font-src ${opts.cspSource} data:`,
    `style-src ${opts.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${opts.nonce}'`,
  ].join('; ');
}

export function webviewHtml(template: string, payload: UiPayload, opts: WebviewHtmlOptions): string {
  if (!/^[A-Za-z0-9]+$/.test(opts.nonce)) throw new Error('nonce inválido');
  if (!template.includes(PAYLOAD_PLACEHOLDER)) throw new Error('Template da interface sem marcador de dados');
  const appTag = template.indexOf(APP_SCRIPT_TAG);
  if (appTag === -1 || template.indexOf(APP_SCRIPT_TAG, appTag + 1) !== -1) {
    throw new Error('Template da interface com script principal inesperado');
  }
  const dataTag = template.indexOf(DATA_SCRIPT_TAG);
  if (dataTag === -1 || dataTag > appTag) throw new Error('Template da interface sem bloco de dados');
  const htmlTag = /^(?:<!doctype html>\s*)?<html\b[^>]*>/i.exec(template);
  if (!htmlTag) throw new Error('Template da interface sem <html>');
  // O script principal (módulo, roda depois do parse) fica no <head>; o <body> vem depois dele.
  const appEnd = template.indexOf('</script>', appTag);
  const bodyMatch = appEnd === -1 ? null : /<body\b[^>]*>/i.exec(template.slice(appEnd));
  if (!bodyMatch) throw new Error('Template da interface sem <body>');
  const bodyEnd = appEnd + bodyMatch.index + bodyMatch[0].length;

  const head =
    `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(opts)}" />\n` +
    `<script nonce="${opts.nonce}">${FETCH_SHIM}</script>\n`;

  // Escuro até o script de tema ler a classe do VS Code (o padrão do painel é o tema escuro).
  const htmlOpen = htmlTag[0].replace(/<html\b/i, '<html data-theme="dark" data-host="vscode"');
  const themeScript = `\n<script nonce="${opts.nonce}">${THEME_SCRIPT}</script>`;

  // Edita só as posições conhecidas: o script principal contém "<script" dentro de strings do React.
  const withApp =
    htmlOpen +
    template.slice(htmlTag[0].length, dataTag) +
    head +
    template.slice(dataTag, appTag) +
    `<script type="module" nonce="${opts.nonce}">` +
    template.slice(appTag + APP_SCRIPT_TAG.length, bodyEnd) +
    themeScript +
    template.slice(bodyEnd);
  const title = `${payload.model.workspace} — StructCraft`.replace(/[<&]/g, '');
  return withApp
    .replace(PAYLOAD_PLACEHOLDER, () => serializePayload(payload))
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`);
}
