import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { PAYLOAD_ELEMENT_ID } from '../../core/model/payload.js';
import { analyze } from '../src/analysis.js';
import { FETCH_SHIM, THEME_SCRIPT, webviewHtml } from '../src/webview-html.js';
import { EXT_ROOT, fixture } from './helpers.js';

const template = readFileSync(join(EXT_ROOT, 'media', 'app.html'), 'utf8');

describe('HTML do painel', () => {
  it('embute o modelo, restringe scripts por nonce e roda o shim antes da interface', async () => {
    const result = await analyze(fixture('layers'));
    const html = webviewHtml(template, result.payload, { nonce: 'abc123', cspSource: 'vscode-webview://x' });

    expect(html).toContain(`<meta http-equiv="Content-Security-Policy"`);
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).not.toMatch(/script-src[^;"]*unsafe/);
    expect(html).toContain('<title>layers — StructCraft</title>');

    const shim = html.indexOf(`<script nonce="abc123">`);
    const app = html.indexOf('<script type="module" nonce="abc123">');
    const data = html.indexOf(`<script id="${PAYLOAD_ELEMENT_ID}"`);
    expect(shim).toBeGreaterThan(-1);
    expect(shim).toBeLessThan(data);
    expect(data).toBeLessThan(app);
    expect(html).not.toContain('<script type="module" crossorigin>');

    // tema: escuro por padrão, ajustado pela classe do VS Code logo ao abrir o <body>
    expect(html).toMatch(/^<!doctype html>\s*<html data-theme="dark" data-host="vscode" lang="pt-BR">/i);
    const body = html.search(/<body\b[^>]*>/);
    const theme = html.indexOf(`<script nonce="abc123">${THEME_SCRIPT}</script>`);
    expect(body).toBeGreaterThan(app);
    expect(theme).toBeGreaterThan(body);
    expect(html.indexOf('<div id="root">')).toBeGreaterThan(theme);

    const json = html.slice(html.indexOf('>', data) + 1, html.indexOf('</script>', data)).trim();
    const payload = JSON.parse(json) as typeof result.payload;
    expect(payload.mode).toBe('live');
    expect(payload.model.workspace).toBe('layers');
  });

  it('recusa template diferente do esperado', () => {
    const payload = { model: { workspace: 'x' } } as never;
    expect(() => webviewHtml('<html></html>', payload, { nonce: 'a', cspSource: 'x' })).toThrow();
    expect(() => webviewHtml(template, payload, { nonce: 'a"b', cspSource: 'x' })).toThrow(/nonce/);
  });
});

describe('shim do fetch', () => {
  function load() {
    const listeners: ((e: { data: unknown }) => void)[] = [];
    const posted: Record<string, unknown>[] = [];
    const window = {
      fetch: () => Promise.resolve('rede'),
      addEventListener: (_type: string, l: (e: { data: unknown }) => void) => listeners.push(l),
    };
    runInNewContext(FETCH_SHIM, {
      window,
      Response,
      URL,
      Map,
      Promise,
      acquireVsCodeApi: () => ({ postMessage: (m: Record<string, unknown>) => posted.push(m) }),
    });
    const deliver = (data: unknown) => {
      for (const l of listeners) l({ data });
    };
    return {
      fetch: window.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>,
      posted,
      deliver,
    };
  }

  it('encaminha /api/* para a extensão e devolve a resposta como Response', async () => {
    const { fetch, posted, deliver } = load();
    const pending = fetch('/api/open', { method: 'POST', body: '{"file":"a","line":2}' });
    expect(posted).toEqual([
      {
        type: 'structcraft:request',
        id: 1,
        method: 'POST',
        path: '/api/open',
        body: '{"file":"a","line":2}',
      },
    ]);
    deliver({ type: 'structcraft:response', id: 1, status: 204, contentType: 'text/plain' });
    const res = await pending;
    expect(res.status).toBe(204);
    expect(res.ok).toBe(true);

    const payload = fetch('/api/payload');
    deliver({ type: 'outra-coisa', id: 2 });
    deliver({
      type: 'structcraft:response',
      id: 2,
      status: 200,
      contentType: 'application/json',
      body: '{"a":1}',
    });
    expect(await (await payload).json()).toEqual({ a: 1 });
  });

  it('deixa outras URLs com o fetch original', async () => {
    const { fetch, posted } = load();
    expect(await fetch('https://exemplo.invalid/x')).toBe('rede');
    expect(posted).toEqual([]);
  });
});

describe('script de tema', () => {
  function load(initial: string[]) {
    const attrs = new Map<string, string>();
    const classes = new Set(initial);
    let onChange: (() => void) | undefined;
    const root = {
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => attrs.set(k, v),
    };
    const body = { classList: { contains: (c: string) => classes.has(c) } };
    class MutationObserver {
      constructor(cb: () => void) {
        onChange = cb;
      }
      observe(target: unknown, opts: { attributeFilter: string[] }) {
        expect(target).toBe(body);
        expect(opts.attributeFilter).toEqual(['class']);
      }
    }
    runInNewContext(THEME_SCRIPT, { document: { documentElement: root, body }, MutationObserver });
    return {
      attrs,
      change(next: string[]) {
        classes.clear();
        for (const c of next) classes.add(c);
        onChange?.();
      },
    };
  }

  it.each([
    [['vscode-light'], 'light'],
    [['vscode-dark'], 'dark'],
    [['vscode-high-contrast'], 'hc-dark'],
    [['vscode-high-contrast', 'vscode-high-contrast-light'], 'hc-light'],
    [['vscode-high-contrast-light'], 'hc-light'],
    [[], 'dark'],
  ])('classe %j vira data-theme="%s"', (classes, expected) => {
    const { attrs } = load(classes);
    expect(attrs.get('data-theme')).toBe(expected);
    expect(attrs.get('data-host')).toBe('vscode');
  });

  it('acompanha a troca de tema do VS Code ao vivo', () => {
    const t = load(['vscode-dark']);
    t.change(['vscode-light']);
    expect(t.attrs.get('data-theme')).toBe('light');
    t.change(['vscode-high-contrast']);
    expect(t.attrs.get('data-theme')).toBe('hc-dark');
  });
});
