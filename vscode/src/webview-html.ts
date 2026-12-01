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

  const head =
    `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(opts)}" />\n` +
    `<script nonce="${opts.nonce}">${FETCH_SHIM}</script>\n`;

  // Edita só as posições conhecidas: o script principal contém "<script" dentro de strings do React.
  const withHead = template.slice(0, dataTag) + head + template.slice(dataTag, appTag);
  const withApp = `${withHead}<script type="module" nonce="${opts.nonce}">${template.slice(appTag + APP_SCRIPT_TAG.length)}`;
  const title = `${payload.model.workspace} — StructCraft`.replace(/[<&]/g, '');
  return withApp
    .replace(PAYLOAD_PLACEHOLDER, () => serializePayload(payload))
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`);
}
