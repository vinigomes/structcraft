import { execFileSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startServe, type RunningServer } from '../../cli/serve.js';
import {
  parseRepo,
  parseSlug,
  repoSlug,
  runAnalysisJob,
  viewPath,
  withBranch,
} from '../../core/remote/github.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

const BRAND = join(import.meta.dirname, '..', '..', 'assets', 'brand');

/** Repos git locais no lugar do GitHub: os testes não dependem de internet. */
const work = mkdtempSync(join(tmpdir(), 'structcraft-serve-'));
const SECRET = 'segredo-fora-do-repo-7f3a';
const SECRET_FILE = join(work, 'segredo.ts');
function makeRepo(name: string, from: string, extra?: (dir: string) => void): void {
  const dir = join(work, 'acme', name);
  mkdirSync(dir, { recursive: true });
  cpSync(from, dir, { recursive: true });
  extra?.(dir);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args],
      { cwd: dir, stdio: 'ignore' },
    );
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
}

let running: RunningServer;
/** No Windows sem Modo de Desenvolvedor não dá para criar links simbólicos (EPERM). */
let canSymlink = true;
const mcp = async (body: unknown) => {
  const res = await fetch(`${running.url}mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as {
    result?: {
      tools?: { name: string; inputSchema: { properties: Record<string, unknown> } }[];
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
      content?: { text: string }[];
    };
  };
};

beforeAll(async () => {
  makeRepo('layers', join(FIXTURES_DIR, 'layers'), (dir) => {
    // link simbólico malicioso apontando para fora do repo: não pode ser seguido
    writeFileSync(SECRET_FILE, `export const segredo = '${SECRET}';\n`);
    try {
      symlinkSync(SECRET_FILE, join(dir, 'src', 'leak.ts'));
    } catch {
      canSymlink = false;
    }
  });
  makeRepo('vazio', join(FIXTURES_DIR, 'minimal-cycle', 'README.md').replace(/README\.md$/, ''), (dir) => {
    rmSync(join(dir, 'src'), { recursive: true, force: true });
    writeFileSync(join(dir, 'notas.txt'), 'sem código');
  });
  running = await startServe({
    port: 0,
    host: '127.0.0.1',
    cloneUrl: (ref) => join(work, ref.owner, ref.repo),
    perIpPerHour: 3,
  });
});

afterAll(async () => {
  // pode não existir se o beforeAll falhou
  await (running as RunningServer | undefined)?.close();
  rmSync(work, { recursive: true, force: true });
});

describe('parseRepo', () => {
  it('aceita os formatos comuns e recusa caminhos', () => {
    expect(parseRepo('expressjs/express')).toEqual({ owner: 'expressjs', repo: 'express' });
    expect(parseRepo('https://github.com/tj/commander.js.git')).toEqual({
      owner: 'tj',
      repo: 'commander.js',
    });
    expect(parseRepo('github.com/a/b/tree/release/v2')).toEqual({ owner: 'a', repo: 'b', ref: 'release/v2' });
    for (const bad of [
      '/etc/passwd',
      '../x/y',
      'https://bitbucket.example.com/a/b',
      'bitbucket.org/so-um',
      'https://gitlab.example.com/a/b',
      'a/b/c',
      '.git/x',
      'a/b/tree/../../x',
      'gitlab.com/so-um',
      'gitlab.com/-g/p',
      'gitlab.com/g/../p',
      'gitlab.com/g/p/-/tree/../../x',
    ]) {
      expect(() => parseRepo(bad)).toThrow();
    }
  });

  it('aceita projetos do gitlab.com, com subgrupos e branch', () => {
    expect(parseRepo('https://gitlab.com/grupo/app.git')).toEqual({
      owner: 'grupo',
      repo: 'app',
      host: 'gitlab.com',
    });
    const nested = parseRepo('gitlab.com/grupo/sub/app/-/tree/release/v2?x=1');
    expect(nested).toEqual({ owner: 'grupo/sub', repo: 'app', ref: 'release/v2', host: 'gitlab.com' });
    expect(parseRepo('https://gitlab.com/grupo/app/-/merge_requests/3')).toEqual({
      owner: 'grupo',
      repo: 'app',
      host: 'gitlab.com',
    });
    expect(repoSlug(nested)).toBe('gitlab.com/grupo/sub/app@release/v2');
    expect(parseSlug(repoSlug(nested))).toEqual(nested);
    expect(parseSlug('acme/app@feat/x')).toEqual({ owner: 'acme', repo: 'app', ref: 'feat/x' });
    expect(() => parseSlug('github.com/acme/app')).toThrow();
    expect(viewPath(nested)).toBe('/r/gitlab.com/grupo/sub/app?ref=release%2Fv2');
    expect(viewPath({ owner: 'acme', repo: 'app' })).toBe('/r/acme/app');
    expect(withBranch(nested, 'main').ref).toBe('main');
    expect(() => withBranch(nested, '../x')).toThrow();
  });
});

describe('structcraft serve', () => {
  it('serve a página inicial e o health check', async () => {
    const home = await fetch(running.url);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('Repositório privado? Rode na sua máquina');
    expect((await fetch(`${running.url}health`)).status).toBe(200);
  });

  it('serve a política de privacidade e a página inicial aponta para ela', async () => {
    const privacy = await fetch(`${running.url}privacy`);
    expect(privacy.status).toBe(200);
    expect(privacy.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await privacy.text()).toContain('<h1>Privacy Policy</h1>');
    expect(await (await fetch(running.url)).text()).toContain('href="/privacy">Privacidade</a>');
  });

  it('serve os ícones do site com o tipo certo', async () => {
    const ico = await fetch(`${running.url}favicon.ico`);
    expect(ico.status).toBe(200);
    expect(ico.headers.get('content-type')).toBe('image/x-icon');
    expect(Buffer.from(await ico.arrayBuffer()).equals(readFileSync(join(BRAND, 'favicon.ico')))).toBe(true);

    const svg = await fetch(`${running.url}favicon.svg`);
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(await svg.text()).toContain('<svg');

    const touch = await fetch(`${running.url}apple-touch-icon.png`);
    expect(touch.headers.get('content-type')).toBe('image/png');
    expect(
      Buffer.from(await touch.arrayBuffer()).equals(readFileSync(join(BRAND, 'apple-touch-icon.png'))),
    ).toBe(true);
  });

  it('analisa um repositório e depois serve a interface com o modelo', async () => {
    expect((await fetch(`${running.url}api/analyze?repo=acme/layers`)).status).toBe(403);
    const res = await fetch(`${running.url}api/analyze?repo=acme/layers`, {
      headers: { 'x-structcraft': '1' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: number; commit: string };
    // 7 arquivos + leak.ts, que o clone grava como arquivo comum contendo só o caminho do link
    expect(body.files).toBe(canSymlink ? 8 : 7);
    expect(body.commit).toMatch(/^[0-9a-f]{40}$/);

    const view = await (await fetch(`${running.url}r/acme/layers`)).text();
    const data =
      /<script id="structcraft-data" type="application\/json">([\s\S]*?)<\/script>/.exec(view)?.[1] ?? '';
    const payload = JSON.parse(data) as { mode: string; model: { workspace: string } };
    expect(payload.mode).toBe('report');
    expect(payload.model.workspace).toBe('acme/layers');
  });

  it('não segue links simbólicos do repositório', async (ctx) => {
    if (!canSymlink) ctx.skip();
    const view = await (await fetch(`${running.url}r/acme/layers`)).text();
    expect(view).not.toContain(SECRET);
  });

  it('mostra tela de espera para repos ainda não analisados e erros claros', async () => {
    const wait = await (await fetch(`${running.url}r/acme/naoexiste`)).text();
    expect(wait).toContain('Analisando acme/naoexiste');
    const missing = await fetch(`${running.url}api/analyze?repo=acme/naoexiste`, {
      headers: { 'x-structcraft': '1' },
    });
    expect(missing.status).toBe(404);
    const empty = await fetch(`${running.url}api/analyze?repo=acme/vazio`, {
      headers: { 'x-structcraft': '1' },
    });
    expect(empty.status).toBe(422);
  });

  it('limita análises novas por IP', async () => {
    const res = await fetch(`${running.url}api/analyze?repo=acme/outro`, {
      headers: { 'x-structcraft': '1' },
    });
    expect(res.status).toBe(429);
    // em cache não conta
    expect(
      (await fetch(`${running.url}api/analyze?repo=acme/layers`, { headers: { 'x-structcraft': '1' } }))
        .status,
    ).toBe(200);
  });
});

describe('MCP remoto (Streamable HTTP)', () => {
  it('lista tools com "repo" e sem campos de caminho local', async () => {
    const init = await mcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
    });
    expect(init.result).toBeDefined();
    const list = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = list.result?.tools ?? [];
    expect(tools.map((t) => t.name)).toContain('structcraft_cycles');
    expect(tools.map((t) => t.name)).not.toContain('structcraft_report');
    for (const t of tools) {
      expect(Object.keys(t.inputSchema.properties)).toContain('repo');
      for (const local of ['path', 'model', 'out', 'save', 'actionsFile', 'baseline']) {
        expect(Object.keys(t.inputSchema.properties)).not.toContain(local);
      }
    }
  });

  it('executa uma análise pelo repo e recusa caminhos', async () => {
    const call = await mcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'structcraft_cycles', arguments: { repo: 'acme/layers' } },
    });
    const cycles = call.result?.structuredContent?.['cycles'] as { members: string[] }[];
    expect(cycles).toHaveLength(1);
    const bad = await mcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'structcraft_tree', arguments: { repo: '/etc' } },
    });
    expect(bad.result?.isError).toBe(true);
  });
});

describe('MCP remoto com análise demorada', () => {
  it('responde "em andamento" sem erro e depois entrega o resultado guardado', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((ok) => {
      release = ok;
    });
    const slow = await startServe({
      port: 0,
      host: '127.0.0.1',
      toolWaitMs: 20,
      cloneUrl: (ref) => join(work, ref.owner, ref.repo),
      job: async (ref) => {
        await gate;
        return runAnalysisJob(ref, {
          cloneUrl: (r) => join(work, r.owner, r.repo),
          allowLocalClone: true,
        });
      },
    });
    const call = async () => {
      const res = await fetch(`${slow.url}mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'structcraft_cycles', arguments: { repo: 'acme/layers' } },
        }),
      });
      return (await res.json()) as {
        result?: { isError?: boolean; structuredContent?: Record<string, unknown> };
      };
    };
    try {
      const first = await call();
      expect(first.result?.isError).toBeFalsy();
      expect(first.result?.structuredContent?.['status']).toBe('em-andamento');
      release();
      await slow.analyzer.analyze({ owner: 'acme', repo: 'layers' });
      const second = await call();
      expect(second.result?.structuredContent?.['cycles']).toHaveLength(1);
    } finally {
      await slow.close();
    }
  });
});
