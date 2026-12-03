import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startServe, type RunningServer } from '../../cli/serve.js';
import {
  githubAuthEnv,
  RemoteAnalyzer,
  RemoteError,
  type RepoAccess,
  type StoredAnalysis,
} from '../../core/remote/github.js';
import { isClientIdUrl, isPublicAddress } from '../../mcp/auth/cimd.js';
import { AesGcmSealer, deriveKeys, s256 } from '../../mcp/auth/crypto.js';
import { createGitHubOAuth, type GitHubOAuth, type GitHubTokens } from '../../mcp/auth/github.js';
import { MemoryKeyValueStore } from '../../mcp/auth/kv.js';
import {
  createAuthServer,
  parseClientDocument,
  redirectMatches,
  type AuthServer,
} from '../../mcp/auth/server.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

/** Login de ponta a ponta com um GitHub falso e repos git locais: sem internet, sem conta real. */
const work = mkdtempSync(join(tmpdir(), 'structcraft-auth-'));
const REDIRECT = 'https://cliente.example/callback';
const CIMD_ID = 'https://cliente-cimd.example/oauth/client.json';

function makeRepo(name: string, fixture: string): void {
  const dir = join(work, 'acme', name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(FIXTURES_DIR, fixture), dir, { recursive: true });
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

/** GitHub falso: guarda o que recebeu para os testes conferirem. */
class FakeGitHub implements GitHubOAuth {
  installUrl = 'https://github.com/apps/structcraft-teste/installations/new';
  exchanged: { code: string; verifier: string }[] = [];
  refreshes = 0;
  readable = true;
  tokensUsed: string[] = [];
  accessTtlMs = 8 * 60 * 60_000;

  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string {
    const qs = new URLSearchParams({
      state: p.state,
      code_challenge: p.codeChallenge,
      redirect_uri: p.redirectUri,
    });
    return `https://github.com/login/oauth/authorize?${qs.toString()}`;
  }
  exchangeCode(code: string, verifier: string): Promise<GitHubTokens> {
    this.exchanged.push({ code, verifier });
    if (code !== 'codigo-do-github') return Promise.reject(new RemoteError('recusado', 401));
    return Promise.resolve(this.tokens('ghu_primeiro'));
  }
  refresh(refreshToken: string): Promise<GitHubTokens> {
    this.refreshes++;
    expect(refreshToken).toBe('ghr_refresh');
    return Promise.resolve(this.tokens(`ghu_renovado_${String(this.refreshes)}`));
  }
  user(token: string) {
    this.tokensUsed.push(token);
    return Promise.resolve({ id: 4242, login: 'pessoa' });
  }
  canRead(token: string) {
    this.tokensUsed.push(token);
    return Promise.resolve(this.readable);
  }
  repos(token: string, limit: number) {
    this.tokensUsed.push(token);
    const all = [
      { repo: 'acme/api', private: true, defaultBranch: 'main' },
      { repo: 'acme/privado', private: true, defaultBranch: 'develop' },
      { repo: 'pessoa/site', private: false, defaultBranch: 'main' },
    ];
    return Promise.resolve({ repos: all.slice(0, limit), truncated: all.length > limit });
  }
  private tokens(access: string): GitHubTokens {
    return {
      accessToken: access,
      accessExpiresAt: Date.now() + this.accessTtlMs,
      refreshToken: 'ghr_refresh',
      refreshExpiresAt: Date.now() + 180 * 24 * 60 * 60_000,
    };
  }
}

const github = new FakeGitHub();
let running: RunningServer;
let auth: AuthServer;
let base: string;
const kv = new MemoryKeyValueStore();

const verifier = 'v'.repeat(64);
const challenge = s256(verifier);

async function register(): Promise<string> {
  const res = await fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Cliente de Teste', redirect_uris: [REDIRECT] }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Faz o caminho do navegador: autorizar → GitHub → volta com o código para o cliente. */
async function login(clientId: string, redirectUri = REDIRECT): Promise<URL> {
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'estado-do-cliente',
    resource: `${base}/mcp`,
  });
  const consent = await fetch(`${base}/authorize?${qs.toString()}`);
  expect(consent.status).toBe(200);
  expect(consent.headers.get('x-frame-options')).toBe('DENY');
  const page = await consent.text();
  const start = /href="([^"]*\/auth\/github\/start\?p=[^"]+)"/.exec(page)?.[1] ?? '';
  const toGitHub = await fetch(start.replace(/&amp;/g, '&'), { redirect: 'manual' });
  expect(toGitHub.status).toBe(302);
  const ghUrl = new URL(toGitHub.headers.get('location') ?? '');
  expect(ghUrl.origin).toBe('https://github.com');
  const cookie = (toGitHub.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const back = await fetch(
    `${base}/auth/callback/github?code=codigo-do-github&state=${ghUrl.searchParams.get('state') ?? ''}`,
    { redirect: 'manual', headers: { cookie } },
  );
  expect(back.status).toBe(302);
  return new URL(back.headers.get('location') ?? '');
}

async function token(params: Record<string, string>) {
  const res = await fetch(`${base}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

async function mcp(accessToken: string | undefined, body: unknown) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return res;
}

async function connect(): Promise<{ clientId: string; access: string; refresh: string }> {
  const clientId = await register();
  const back = await login(clientId);
  const tokens = await token({
    grant_type: 'authorization_code',
    client_id: clientId,
    code: back.searchParams.get('code') ?? '',
    code_verifier: verifier,
    redirect_uri: REDIRECT,
  });
  expect(tokens.status).toBe(200);
  return { clientId, access: tokens.body['access_token'] ?? '', refresh: tokens.body['refresh_token'] ?? '' };
}

beforeAll(async () => {
  // os repos são criados antes de subir o servidor: git síncrono no meio dos testes trava o
  // processo, e a volta do event loop pode fechar por keep-alive um socket que o fetch acabou de reusar
  makeRepo('privado', 'layers');
  makeRepo('outro', 'minimal-cycle');
  makeRepo('conta', 'layers');
  // a porta só é conhecida depois de subir; o emissor precisa dela, então sobe em duas etapas
  const probe = await startServe({ port: 0, host: '127.0.0.1' });
  const port = new URL(probe.url).port;
  await probe.close();
  base = `http://127.0.0.1:${port}`;
  const keys = deriveKeys(Buffer.alloc(32, 7));
  auth = createAuthServer({
    issuer: base,
    kv,
    sealer: new AesGcmSealer(keys.sealing),
    signingKey: keys.signing,
    github,
    fetchClientDocument: (url) =>
      url === CIMD_ID
        ? Promise.resolve(
            JSON.stringify({ client_id: CIMD_ID, client_name: 'Cliente CIMD', redirect_uris: [REDIRECT] }),
          )
        : Promise.reject(new Error('não encontrado')),
  });
  running = await startServe({
    port: Number(port),
    host: '127.0.0.1',
    publicUrl: base,
    cloneUrl: (ref) => join(work, ref.owner, ref.repo),
    auth,
  });
});

afterAll(async () => {
  await (running as RunningServer | undefined)?.close();
  rmSync(work, { recursive: true, force: true });
});

describe('descoberta do login', () => {
  it('publica os metadados do recurso e do servidor de autorização', async () => {
    const prm = (await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json()) as Record<
      string,
      unknown
    >;
    expect(prm['resource']).toBe(`${base}/mcp`);
    expect(prm['authorization_servers']).toEqual([base]);
    const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<
      string,
      unknown
    >;
    expect(as['issuer']).toBe(base);
    expect(as['code_challenge_methods_supported']).toEqual(['S256']);
    expect(as['client_id_metadata_document_supported']).toBe(true);
    expect(as['authorization_response_iss_parameter_supported']).toBe(true);
    expect(as['token_endpoint_auth_methods_supported']).toEqual(['none']);
  });

  it('/mcp sem token responde 401 apontando para os metadados', async () => {
    const res = await mcp(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(
      `resource_metadata="${base}/.well-known/oauth-protected-resource"`,
    );
    const bad = await mcp('sc_at_inventado', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });
});

describe('conexão com GitHub', () => {
  it('devolve ao cliente um código com state e iss, trocado por tokens só com o PKCE certo', async () => {
    const clientId = await register();
    const back = await login(clientId);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('estado-do-cliente');
    expect(back.searchParams.get('iss')).toBe(base);
    const code = back.searchParams.get('code') ?? '';
    expect(code).not.toBe('');
    // o GitHub recebeu o verificador PKCE do próprio StructCraft
    expect(github.exchanged.at(-1)?.verifier).toMatch(/^[A-Za-z0-9_-]{40,}$/);

    const wrong = await token({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: 'x'.repeat(64),
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body['error']).toBe('invalid_grant');
    // o código é de uso único: a tentativa errada já o consumiu
    const reused = await token({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
    });
    expect(reused.body['error']).toBe('invalid_grant');
  });

  it('não aceita a volta do GitHub em outro navegador', async () => {
    const clientId = await register();
    const qs = new URLSearchParams({
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    const page = await (await fetch(`${base}/authorize?${qs.toString()}`)).text();
    const start = /href="([^"]*\/auth\/github\/start\?p=[^"]+)"/.exec(page)?.[1] ?? '';
    const toGitHub = await fetch(start, { redirect: 'manual' });
    const state = new URL(toGitHub.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const back = await fetch(`${base}/auth/callback/github?code=codigo-do-github&state=${state}`, {
      redirect: 'manual',
    });
    expect(back.status).toBe(400);
  });

  it('recusa redirect não registrado, recurso de outro servidor e PKCE ausente', async () => {
    const clientId = await register();
    const ask = (extra: Record<string, string>) =>
      fetch(
        `${base}/authorize?${new URLSearchParams({
          client_id: clientId,
          redirect_uri: REDIRECT,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          ...extra,
        }).toString()}`,
        { redirect: 'manual' },
      );
    expect((await ask({ redirect_uri: 'https://atacante.example/cb' })).status).toBe(400);
    const target = await ask({ resource: 'https://outro.example/mcp' });
    expect(new URL(target.headers.get('location') ?? '').searchParams.get('error')).toBe('invalid_target');
    const plain = await ask({ code_challenge_method: 'plain' });
    expect(new URL(plain.headers.get('location') ?? '').searchParams.get('error')).toBe('invalid_request');
    expect((await ask({ client_id: 'dcr_inexistente' })).status).toBe(400);
  });

  it('aceita cliente por documento CIMD e recusa documento que não bate com a URL', async () => {
    const back = await login(CIMD_ID);
    expect(back.searchParams.get('code')).not.toBeNull();
    expect(
      parseClientDocument(
        CIMD_ID,
        JSON.stringify({ client_id: 'https://outro.example/x', redirect_uris: [REDIRECT] }),
      ),
    ).toBeUndefined();
    expect(
      parseClientDocument(
        CIMD_ID,
        JSON.stringify({ client_id: CIMD_ID, redirect_uris: ['http://atacante.example/cb'] }),
      ),
    ).toBeUndefined();
    expect(
      parseClientDocument(
        CIMD_ID,
        JSON.stringify({
          client_id: CIMD_ID,
          redirect_uris: [REDIRECT],
          token_endpoint_auth_method: 'client_secret_basic',
        }),
      ),
    ).toBeUndefined();
  });

  it('o refresh token é rotativo: vale uma vez', async () => {
    const { clientId, refresh } = await connect();
    const first = await token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh });
    expect(first.status).toBe(200);
    expect(first.body['refresh_token']).not.toBe(refresh);
    const again = await token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh });
    expect(again.body['error']).toBe('invalid_grant');
    const otherClient = await register();
    const stolen = await token({
      grant_type: 'refresh_token',
      client_id: otherClient,
      refresh_token: first.body['refresh_token'] ?? '',
    });
    expect(stolen.body['error']).toBe('invalid_grant');
  });

  it('/revoke derruba o token de acesso', async () => {
    const { clientId, access } = await connect();
    await fetch(`${base}/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: access, client_id: clientId }).toString(),
    });
    expect((await mcp(access, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
  });
});

describe('MCP com login', () => {
  it('analisa um repositório privado na conta e entrega um link pessoal da interface', async () => {
    const { access } = await connect();
    const list = (await (await mcp(access, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as {
      result: { tools: { name: string; description: string }[] };
    };
    const names = list.result.tools.map((t) => t.name);
    expect(names).toContain('structcraft_account');
    expect(list.result.tools.find((t) => t.name === 'structcraft_scan')?.description).toContain('privado');

    const call = async (name: string, args: Record<string, unknown>) =>
      (
        (await (
          await mcp(access, {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name, arguments: args },
          })
        ).json()) as { result: { structuredContent?: Record<string, unknown>; isError?: boolean } }
      ).result;

    const scan = await call('structcraft_scan', { repo: 'acme/privado' });
    expect(scan.isError).toBeFalsy();
    expect(scan.structuredContent?.['repo']).toBe('acme/privado');

    // o resultado é da conta: sem login, ninguém o encontra
    expect(await running.analyzer.cached({ owner: 'acme', repo: 'privado' })).toBeUndefined();
    const anon = await (await fetch(`${base}/r/acme/privado`)).text();
    expect(anon).not.toContain('structcraft-data');

    const ui = await call('structcraft_open_ui', { repo: 'acme/privado' });
    const link = ui.structuredContent?.['url'] as string;
    expect(link).toMatch(new RegExp(`^${base}/s/`));
    const page = await fetch(link);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('structcraft-data');
    expect((await fetch(`${link.slice(0, -2)}xx`)).status).toBe(404);

    const account = await call('structcraft_account', {});
    expect(account.structuredContent?.['github']).toEqual({ login: 'pessoa', conectado: true });
    expect(account.structuredContent?.['instalarApp']).toBe(github.installUrl);

    expect(names).toContain('structcraft_list_repos');
    const repos = await call('structcraft_list_repos', {});
    expect(repos.structuredContent?.['github']).toBe('pessoa');
    expect(repos.structuredContent?.['repositorios']).toEqual([
      { repo: 'acme/api', privado: true, branchPadrao: 'main' },
      { repo: 'acme/privado', privado: true, branchPadrao: 'develop' },
      { repo: 'pessoa/site', privado: false, branchPadrao: 'main' },
    ]);
    expect(repos.structuredContent?.['incompleta']).toBeUndefined();
    const filtered = await call('structcraft_list_repos', { filter: 'ACME', limit: 1 });
    expect(filtered.structuredContent?.['repositorios']).toEqual([
      { repo: 'acme/api', privado: true, branchPadrao: 'main' },
    ]);
    expect(filtered.structuredContent?.['incompleta']).toBe(true);
    const none = await call('structcraft_list_repos', { filter: 'nada' });
    expect(none.structuredContent?.['total']).toBe(0);
    expect(none.structuredContent?.['instalarApp']).toBe(github.installUrl);
  });

  it('reconfere o acesso antes de servir um resultado guardado', async () => {
    const stored: StoredAnalysis = {
      schemaVersion: 1,
      key: 'acme/x',
      scope: 'acct:a1',
      ref: { owner: 'acme', repo: 'x' },
      sha: 'f'.repeat(40),
      model: { schemaVersion: 1, nodes: [], edges: [] } as unknown as StoredAnalysis['model'],
      config: {},
      files: 0,
      analyzedAt: Date.now(),
    };
    let now = 0;
    let readable = true;
    const analyzer = new RemoteAnalyzer({ job: () => Promise.resolve(stored), now: () => now });
    const access: RepoAccess = {
      scope: 'acct:a1',
      token: () => Promise.resolve('t'),
      canRead: () => Promise.resolve(readable),
    };
    await analyzer.analyze({ owner: 'acme', repo: 'x' }, access);
    readable = false;
    // dentro de 5 minutos o clone recente vale como prova de acesso
    expect(await analyzer.cached({ owner: 'acme', repo: 'x' }, access)).toBe(stored);
    now = 6 * 60_000;
    await expect(analyzer.cached({ owner: 'acme', repo: 'x' }, access)).rejects.toThrow(/Sem acesso/);
    // outra conta não vê o resultado
    expect(
      await analyzer.cached({ owner: 'acme', repo: 'x' }, { ...access, scope: 'acct:a2' }),
    ).toBeUndefined();
  });

  it('a mesma pessoa conectando de novo continua na mesma conta', async () => {
    await connect();
    const first = await kv.get('ghuser#4242');
    expect(first).toMatch(/^a_/);
    await connect();
    expect(await kv.get('ghuser#4242')).toBe(first);
  });

  it('renova o token do GitHub quando ele vence', async () => {
    github.accessTtlMs = 60_000; // vence dentro da margem de 5 minutos
    const { access } = await connect();
    github.accessTtlMs = 8 * 60 * 60_000;
    const before = github.refreshes;
    // repositório ainda não analisado: o clone pede o token da pessoa
    const res = await mcp(access, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'structcraft_cycles', arguments: { repo: 'acme/outro' } },
    });
    const body = (await res.json()) as { result: { isError?: boolean } };
    expect(body.result.isError).toBeFalsy();
    expect(github.refreshes).toBe(before + 1);
  });
});

/** Login pela página da conta: o navegador vai ao GitHub e volta com um cookie de sessão. */
async function browserLogin(): Promise<string> {
  const start = await fetch(`${base}/conta/entrar`, { redirect: 'manual' });
  expect(start.status).toBe(302);
  const ghUrl = new URL(start.headers.get('location') ?? '');
  expect(ghUrl.origin).toBe('https://github.com');
  expect(ghUrl.searchParams.get('redirect_uri')).toBe(`${base}/auth/callback/github`);
  const loginCookie = (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const back = await fetch(
    `${base}/auth/callback/github?code=codigo-do-github&state=${ghUrl.searchParams.get('state') ?? ''}`,
    { redirect: 'manual', headers: { cookie: loginCookie } },
  );
  expect(back.status).toBe(302);
  expect(back.headers.get('location')).toBe(`${base}/conta`);
  const cookies = back.headers.getSetCookie();
  // o cookie do login é apagado e o da sessão fica, só HTTP
  expect(cookies.some((c) => c.startsWith('sc_login=;') && c.includes('Max-Age=0'))).toBe(true);
  const session = cookies.find((c) => c.startsWith('sc_session=')) ?? '';
  expect(session).toContain('HttpOnly');
  expect(session).toContain('SameSite=Lax');
  return session.split(';')[0] ?? '';
}

describe('página da conta', () => {
  it('sem sessão mostra o botão de entrar; abrir manda para a conta', async () => {
    const page = await fetch(`${base}/conta`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(await page.text()).toContain('href="/conta/entrar"');
    const open = await fetch(`${base}/conta/abrir?repo=acme/privado`, { redirect: 'manual' });
    expect(open.status).toBe(302);
    expect(open.headers.get('location')).toBe('/conta');
    expect(await (await fetch(`${base}/`)).text()).toContain('href="/conta"');
  });

  it('entra com o GitHub, lista os repositórios, filtra e abre a análise', async () => {
    const cookie = await browserLogin();
    const page = await fetch(`${base}/conta`, { headers: { cookie } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<strong>pessoa</strong>');
    expect(html).toContain('href="/conta/abrir?repo=acme%2Fapi"');
    expect(html).toContain('pessoa/site');
    expect(html).toContain(github.installUrl);

    const filtered = await (await fetch(`${base}/conta?q=SITE`, { headers: { cookie } })).text();
    expect(filtered).toContain('pessoa/site');
    expect(filtered).not.toContain('acme/api');
    const none = await (await fetch(`${base}/conta?q=%3Cnada%3E`, { headers: { cookie } })).text();
    expect(none).toContain('&lt;nada&gt;');
    expect(none).not.toContain('<nada>');

    const open = await fetch(`${base}/conta/abrir?repo=acme/conta`, { redirect: 'manual', headers: { cookie } });
    expect(open.status).toBe(302);
    const link = open.headers.get('location') ?? '';
    expect(link).toMatch(new RegExp(`^${base}/s/`));
    expect(await (await fetch(link)).text()).toContain('structcraft-data');
    // o resultado é da conta, não do link público
    expect(await running.analyzer.cached({ owner: 'acme', repo: 'conta' })).toBeUndefined();

    github.readable = false;
    const denied = await fetch(`${base}/conta/abrir?repo=acme/fechado`, { headers: { cookie } });
    github.readable = true;
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(await denied.text()).toContain('Voltar para a lista');
  });

  it('sair apaga a sessão; pedido de outro site é recusado', async () => {
    const cookie = await browserLogin();
    const foreign = await fetch(`${base}/conta/sair`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, origin: 'https://outro.example' },
    });
    expect(foreign.status).toBe(403);
    expect(await (await fetch(`${base}/conta`, { headers: { cookie } })).text()).toContain('Seus repositórios');

    const out = await fetch(`${base}/conta/sair`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, origin: base },
    });
    expect(out.status).toBe(303);
    expect(out.headers.get('location')).toBe(`${base}/conta`);
    expect(await (await fetch(`${base}/conta`, { headers: { cookie } })).text()).toContain('Entrar com GitHub');
    expect((await fetch(`${base}/conta/sair`)).status).toBe(405);
  });

  it('cookie de sessão inventado ou de login do MCP não vale', async () => {
    for (const cookie of ['sc_session=inventado-mas-com-tamanho-ok', 'sc_session=<x>', 'sc_login=abc']) {
      const html = await (await fetch(`${base}/conta`, { headers: { cookie } })).text();
      expect(html).toContain('Entrar com GitHub');
    }
    // a volta do GitHub sem o cookie do login não cria sessão
    const start = await fetch(`${base}/conta/entrar`, { redirect: 'manual' });
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const back = await fetch(`${base}/auth/callback/github?code=codigo-do-github&state=${state}`, {
      redirect: 'manual',
    });
    expect(back.status).toBe(400);
    expect(back.headers.getSetCookie().some((c) => c.startsWith('sc_session='))).toBe(false);
  });
});

describe('peças do login', () => {
  it('putIfAbsent grava só a primeira vez e respeita o prazo', async () => {
    let clock = 1_000;
    const store = new MemoryKeyValueStore(() => clock);
    expect(await store.putIfAbsent('k', 'a', 2_000)).toBeUndefined();
    expect(await store.putIfAbsent('k', 'b')).toBe('a');
    clock = 2_000;
    expect(await store.putIfAbsent('k', 'c')).toBeUndefined();
    expect(await store.get('k')).toBe('c');
  });

  it('credencial do clone fica no cabeçalho, restrita ao github.com', () => {
    const env = githubAuthEnv('ghu_segredo');
    expect(env['GIT_CONFIG_KEY_0']).toBe('http.https://github.com/.extraHeader');
    expect(env['GIT_CONFIG_VALUE_0']).toBe(
      `Authorization: Basic ${Buffer.from('x-access-token:ghu_segredo').toString('base64')}`,
    );
  });

  it('cifra amarrada ao contexto', async () => {
    const sealer = new AesGcmSealer(deriveKeys(Buffer.alloc(32, 1)).sealing);
    const sealed = await sealer.seal('ghu_x', 'github-access:a1');
    expect(sealed).not.toContain('ghu_x');
    expect(await sealer.open(sealed, 'github-access:a1')).toBe('ghu_x');
    await expect(sealer.open(sealed, 'github-access:a2')).rejects.toThrow();
  });

  it('busca de CIMD só em https público', () => {
    expect(isClientIdUrl('https://claude.ai/oauth/client.json')).toBe(true);
    for (const bad of [
      'http://claude.ai/x',
      'https://claude.ai/',
      'https://127.0.0.1/x',
      'https://localhost/x',
      'https://claude.ai:8443/x',
      'https://u:p@claude.ai/x',
    ])
      expect(isClientIdUrl(bad)).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    for (const ip of [
      '10.0.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '192.168.1.1',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
    ])
      expect(isPublicAddress(ip)).toBe(false);
  });

  it('redirect de loopback aceita qualquer porta; os demais, só exato', () => {
    expect(redirectMatches('http://127.0.0.1:5555/callback', 'http://127.0.0.1/callback')).toBe(true);
    expect(redirectMatches('http://127.0.0.1:5555/outro', 'http://127.0.0.1/callback')).toBe(false);
    expect(
      redirectMatches('https://claude.ai/api/mcp/auth_callback', 'https://claude.ai/api/mcp/auth_callback'),
    ).toBe(true);
    expect(
      redirectMatches(
        'https://claude.ai:444/api/mcp/auth_callback',
        'https://claude.ai/api/mcp/auth_callback',
      ),
    ).toBe(false);
  });

  it('cliente do GitHub: PKCE no link e erro do corpo vira falha', async () => {
    const calls: string[] = [];
    const gh = createGitHubOAuth(
      { clientId: 'Iv1.teste', clientSecret: 'segredo', appSlug: 'structcraft' },
      (url) => {
        calls.push(url);
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'bad_verification_code' }), { status: 200 }),
        );
      },
    );
    const link = new URL(
      gh.authorizeUrl({
        state: 's',
        codeChallenge: 'c',
        redirectUri: 'https://structcraft.dev/auth/callback/github',
      }),
    );
    expect(link.searchParams.get('code_challenge_method')).toBe('S256');
    expect(link.searchParams.get('client_id')).toBe('Iv1.teste');
    await expect(gh.exchangeCode('x', 'v', 'https://structcraft.dev/auth/callback/github')).rejects.toThrow(
      /recusou/,
    );
    expect(calls).toEqual(['https://github.com/login/oauth/access_token']);
    expect(gh.installUrl).toBe('https://github.com/apps/structcraft/installations/new');
  });

  it('cliente do GitHub: lista os repositórios de todas as instalações, paginado e em ordem', async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const page = (n: number, prefix: string) =>
      Array.from({ length: n }, (_, i) => ({
        full_name: `${prefix}/r${String(i).padStart(3, '0')}`,
        private: i % 2 === 0,
        default_branch: 'main',
      }));
    const gh = createGitHubOAuth({ clientId: 'Iv1.teste', clientSecret: 'segredo' }, (url, init) => {
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      const u = new URL(url);
      const n = u.searchParams.get('page');
      let body: unknown = {};
      if (u.pathname === '/user/installations') body = { installations: [{ id: 9 }, { id: 3 }] };
      else if (u.pathname === '/user/installations/3/repositories')
        body = { repositories: n === '1' ? page(100, 'zeta') : page(5, 'zeta-b') };
      else if (u.pathname === '/user/installations/9/repositories')
        // o mesmo repositório pode aparecer em duas instalações
        body = { repositories: [{ full_name: 'alfa/app', private: true }, ...page(1, 'zeta')] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    const all = await gh.repos('ghu_x', 1000);
    expect(all.truncated).toBe(false);
    expect(all.repos).toHaveLength(106);
    expect(all.repos[0]).toEqual({ repo: 'alfa/app', private: true, defaultBranch: 'main' });
    expect(all.repos.map((r) => r.repo)).toEqual([...all.repos.map((r) => r.repo)].sort());
    expect(calls.every((c) => c.auth === 'Bearer ghu_x')).toBe(true);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/user/installations',
      '/user/installations/3/repositories',
      '/user/installations/3/repositories',
      '/user/installations/9/repositories',
    ]);

    const few = await gh.repos('ghu_x', 10);
    expect(few.truncated).toBe(true);
    expect(few.repos).toHaveLength(10);

    const refused = createGitHubOAuth({ clientId: 'c', clientSecret: 's' }, () =>
      Promise.resolve(new Response('{}', { status: 401 })),
    );
    await expect(refused.repos('ghu_x', 10)).rejects.toThrow(/Conecte o GitHub de novo/);
  });
});
