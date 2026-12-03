import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startServe, type RunningServer } from '../../cli/serve.js';
import { cloneAuthEnv, gitlabAuthEnv, RemoteError } from '../../core/remote/github.js';
import { AesGcmSealer, deriveKeys, s256 } from '../../mcp/auth/crypto.js';
import type { GitOAuth, OAuthTokens } from '../../mcp/auth/github.js';
import { createGitLabOAuth } from '../../mcp/auth/gitlab.js';
import { MemoryKeyValueStore } from '../../mcp/auth/kv.js';
import { createAuthServer, type AuthServer } from '../../mcp/auth/server.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

/** Login com GitLab de ponta a ponta, com GitHub e GitLab falsos e repos git locais. */
const work = mkdtempSync(join(tmpdir(), 'structcraft-gitlab-'));
const REDIRECT = 'https://cliente.example/callback';

function makeRepo(path: string, fixture: string): void {
  const dir = join(work, path);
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

/** Site falso: um código aceito, um usuário e uma lista fixa de repositórios. */
class FakeSite implements GitOAuth {
  refreshes = 0;
  readable = true;
  failRepos = false;
  accessTtlMs = 2 * 60 * 60_000;
  tokensUsed: string[] = [];

  constructor(
    private readonly name: 'github' | 'gitlab',
    private readonly person: { id: number; login: string },
    private readonly list: { repo: string; private: boolean; defaultBranch: string }[],
  ) {}

  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string {
    const qs = new URLSearchParams({
      state: p.state,
      code_challenge: p.codeChallenge,
      redirect_uri: p.redirectUri,
    });
    return `https://${this.name}.com/oauth/authorize?${qs.toString()}`;
  }
  exchangeCode(code: string): Promise<OAuthTokens> {
    if (code !== `codigo-do-${this.name}`) return Promise.reject(new RemoteError('recusado', 401));
    return Promise.resolve(this.tokens(`${this.name}_primeiro`));
  }
  refresh(): Promise<OAuthTokens> {
    this.refreshes++;
    return Promise.resolve(this.tokens(`${this.name}_renovado_${String(this.refreshes)}`));
  }
  user(token: string) {
    this.tokensUsed.push(token);
    return Promise.resolve(this.person);
  }
  canRead(token: string) {
    this.tokensUsed.push(token);
    return Promise.resolve(this.readable);
  }
  repos(token: string, limit: number) {
    this.tokensUsed.push(token);
    if (this.failRepos)
      return Promise.reject(new RemoteError(`O ${this.name} recusou o acesso. Conecte de novo.`, 401));
    return Promise.resolve({ repos: this.list.slice(0, limit), truncated: this.list.length > limit });
  }
  private tokens(access: string): OAuthTokens {
    return {
      accessToken: access,
      accessExpiresAt: Date.now() + this.accessTtlMs,
      refreshToken: `${this.name}_refresh`,
    };
  }
}

const github = new FakeSite('github', { id: 4242, login: 'pessoa' }, [
  { repo: 'acme/api', private: true, defaultBranch: 'main' },
]);
const gitlab = new FakeSite('gitlab', { id: 77, login: 'pessoa-gl' }, [
  { repo: 'gitlab.com/grupo/sub/app', private: true, defaultBranch: 'main' },
  { repo: 'gitlab.com/grupo/publico', private: false, defaultBranch: 'main' },
]);
let running: RunningServer;
let auth: AuthServer;
let base: string;
const kv = new MemoryKeyValueStore();
const verifier = 'v'.repeat(64);

async function register(): Promise<string> {
  const res = await fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Cliente de Teste', redirect_uris: [REDIRECT] }),
  });
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Cliente MCP: consentimento → site escolhido → código → tokens do StructCraft. */
async function connect(site: 'github' | 'gitlab'): Promise<string> {
  const clientId = await register();
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: s256(verifier),
    code_challenge_method: 'S256',
    state: 'estado',
  });
  const page = await (await fetch(`${base}/authorize?${qs.toString()}`)).text();
  expect(page).toContain('Continuar com GitLab');
  const start = new RegExp(`href="([^"]*/auth/${site}/start\\?p=[^"]+)"`).exec(page)?.[1] ?? '';
  const toSite = await fetch(start, { redirect: 'manual' });
  const siteUrl = new URL(toSite.headers.get('location') ?? '');
  expect(siteUrl.origin).toBe(`https://${site}.com`);
  expect(siteUrl.searchParams.get('redirect_uri')).toBe(`${base}/auth/callback/${site}`);
  const cookie = (toSite.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const back = await fetch(
    `${base}/auth/callback/${site}?code=codigo-do-${site}&state=${siteUrl.searchParams.get('state') ?? ''}`,
    { redirect: 'manual', headers: { cookie } },
  );
  const code = new URL(back.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const res = await fetch(`${base}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    }).toString(),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function call(access: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${access}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (
    (await res.json()) as {
      result: { structuredContent?: Record<string, unknown>; isError?: boolean; content: { text: string }[] };
    }
  ).result;
}

/** Página da conta: entra (ou liga mais um site, se já houver sessão) e devolve o cookie da sessão. */
async function browser(site: 'github' | 'gitlab', session?: string): Promise<string> {
  const start = await fetch(`${base}/conta/entrar${site === 'gitlab' ? '?com=gitlab' : ''}`, {
    redirect: 'manual',
    ...(session ? { headers: { cookie: session } } : {}),
  });
  expect(start.status).toBe(302);
  const siteUrl = new URL(start.headers.get('location') ?? '');
  expect(siteUrl.origin).toBe(`https://${site}.com`);
  const loginCookie = (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const back = await fetch(
    `${base}/auth/callback/${site}?code=codigo-do-${site}&state=${siteUrl.searchParams.get('state') ?? ''}`,
    { redirect: 'manual', headers: { cookie: loginCookie } },
  );
  expect(back.status).toBe(302);
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('sc_session=')) ?? '';
  return cookie.split(';')[0] ?? '';
}

beforeAll(async () => {
  makeRepo('grupo/sub/app', 'layers');
  makeRepo('grupo/publico', 'minimal-cycle');
  makeRepo('acme/api', 'layers');
  const probe = await startServe({ port: 0, host: '127.0.0.1' });
  const port = new URL(probe.url).port;
  await probe.close();
  base = `http://127.0.0.1:${port}`;
  const keys = deriveKeys(Buffer.alloc(32, 9));
  auth = createAuthServer({
    issuer: base,
    kv,
    sealer: new AesGcmSealer(keys.sealing),
    signingKey: keys.signing,
    github,
    gitlab,
    fetchClientDocument: () => Promise.reject(new Error('não usado')),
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

describe('login com GitLab no MCP', () => {
  it('conecta pelo GitLab, analisa um projeto privado com subgrupo e lista os projetos', async () => {
    const access = await connect('gitlab');
    expect(await kv.get('gluser#77')).toMatch(/^a_/);
    expect(await kv.get('ghuser#4242')).toBeUndefined();

    const scan = await call(access, 'structcraft_scan', { repo: 'https://gitlab.com/grupo/sub/app' });
    expect(scan.isError).toBeFalsy();
    expect(scan.structuredContent?.['repo']).toBe('gitlab.com/grupo/sub/app');

    const ui = await call(access, 'structcraft_open_ui', { repo: 'gitlab.com/grupo/sub/app' });
    expect(ui.structuredContent?.['url']).toMatch(new RegExp(`^${base}/s/`));

    const account = await call(access, 'structcraft_account', {});
    expect(account.structuredContent?.['gitlab']).toEqual({ login: 'pessoa-gl', conectado: true });
    expect(account.structuredContent?.['github']).toBeUndefined();
    expect(account.structuredContent?.['conectarMais']).toEqual({ sites: ['github'], url: `${base}/conta` });
    expect(account.structuredContent?.['instalarApp']).toBeUndefined();

    const repos = await call(access, 'structcraft_list_repos', {});
    expect(repos.structuredContent?.['gitlab']).toBe('pessoa-gl');
    expect(repos.structuredContent?.['repositorios']).toEqual([
      { repo: 'gitlab.com/grupo/publico', privado: false, branchPadrao: 'main' },
      { repo: 'gitlab.com/grupo/sub/app', privado: true, branchPadrao: 'main' },
    ]);

    // sem o GitHub ligado, um repositório do GitHub pede para conectar o GitHub
    const other = await call(access, 'structcraft_scan', { repo: 'acme/api' });
    expect(other.isError).toBe(true);
    expect(other.content[0]?.text).toContain('Conecte o GitHub');
  });

  it('o token e a renovação seguem o site do repositório', async () => {
    gitlab.accessTtlMs = 60_000; // dentro da margem de 5 minutos: renova
    const access = await connect('gitlab');
    gitlab.accessTtlMs = 2 * 60 * 60_000;
    const ctx = await auth.authenticate({
      headers: { authorization: `Bearer ${access}` },
    } as IncomingMessage);
    expect(ctx?.logins).toEqual({ gitlab: 'pessoa-gl' });
    const before = gitlab.refreshes;
    const ref = { owner: 'grupo', repo: 'app', host: 'gitlab.com' as const };
    expect(await ctx?.access.token(ref)).toBe(`gitlab_renovado_${String(before + 1)}`);
    // renovado e guardado: a próxima chamada não renova de novo
    expect(await ctx?.access.token(ref)).toBe(`gitlab_renovado_${String(before + 1)}`);
    await expect(ctx?.access.token({ owner: 'acme', repo: 'api' })).rejects.toThrow(/Conecte o GitHub/);
    gitlab.readable = false;
    expect(await ctx?.access.canRead(ref)).toBe(false);
    gitlab.readable = true;
  });
});

describe('página da conta com GitLab', () => {
  it('GitLab que já é de outra conta: a sessão passa para a conta dele, sem juntar', async () => {
    const first = await browser('github');
    const login = await (await fetch(`${base}/conta`, { headers: { cookie: first } })).text();
    expect(login).toContain('href="/conta/entrar?com=gitlab"');
    expect(login).toContain('Conectar o GitLab');

    const session = await browser('gitlab', first);
    // o usuário do GitLab já era de uma conta (do teste do MCP): a sessão passa para ela
    const glAccount = await kv.get('gluser#77');
    const ghAccount = await kv.get('ghuser#4242');
    expect(glAccount).toMatch(/^a_/);
    expect(ghAccount).toMatch(/^a_/);
    expect(glAccount).not.toBe(ghAccount);
    const html = await (await fetch(`${base}/conta`, { headers: { cookie: session } })).text();
    expect(html).toContain('gitlab.com/grupo/sub/app');
    expect(html).not.toContain('acme/api');
  });

  it('pessoa nova: GitHub e depois GitLab viram uma conta só, com as duas listas', async () => {
    const fresh = new FakeSite('gitlab', { id: 88, login: 'nova-gl' }, [
      { repo: 'gitlab.com/nova/proj', private: true, defaultBranch: 'dev' },
    ]);
    const freshGitHub = new FakeSite('github', { id: 99, login: 'nova' }, [
      { repo: 'nova/site', private: false, defaultBranch: 'main' },
    ]);
    const keys = deriveKeys(Buffer.alloc(32, 3));
    const store = new MemoryKeyValueStore();
    const server = createAuthServer({
      issuer: 'https://structcraft.test',
      kv: store,
      sealer: new AesGcmSealer(keys.sealing),
      signingKey: keys.signing,
      github: freshGitHub,
      gitlab: fresh,
      fetchClientDocument: () => Promise.reject(new Error('não usado')),
    });
    expect(server.providers).toEqual(['github', 'gitlab']);
    // conta com GitHub, criada direto no armazenamento pelo caminho do navegador
    const { session, accountId } = await browserOn(server, 'github');
    const linked = await browserOn(server, 'gitlab', session);
    expect(linked.accountId).toBe(accountId);
    expect(await store.get('gluser#88')).toBe(accountId);
    expect(await store.get('ghuser#99')).toBe(accountId);
    const ctx = await server.session(fakeReq({ cookie: linked.session }));
    expect(ctx?.logins).toEqual({ github: 'nova', gitlab: 'nova-gl' });
    expect(ctx?.connectable).toEqual([]);
    const list = await ctx?.listRepos(10);
    expect(list?.repos.map((r) => r.repo)).toEqual(['gitlab.com/nova/proj', 'nova/site']);

    // um site fora do ar não derruba a lista do outro
    fresh.failRepos = true;
    const partial = await ctx?.listRepos(10);
    expect(partial?.repos.map((r) => r.repo)).toEqual(['nova/site']);
    expect(partial?.problems?.[0]?.provider).toBe('gitlab');
    freshGitHub.failRepos = true;
    await expect(ctx?.listRepos(10)).rejects.toThrow();
  });

  it('volta de um site com o login começado em outro é recusada', async () => {
    const start = await fetch(`${base}/conta/entrar?com=gitlab`, { redirect: 'manual' });
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const back = await fetch(`${base}/auth/callback/github?code=codigo-do-github&state=${state}`, {
      redirect: 'manual',
      headers: { cookie },
    });
    expect(back.status).toBe(400);
    expect((await fetch(`${base}/conta/entrar?com=bitbucket`)).status).toBe(404);
    const page = await (await fetch(`${base}/conta`)).text();
    expect(page).toContain('href="/conta/entrar?com=gitlab"');
  });

  it('projeto público do GitLab abre sem login pela interface', async () => {
    const view = await fetch(`${base}/r/gitlab.com/grupo/publico`);
    expect(await view.text()).toContain('/api/analyze?repo=gitlab.com%2Fgrupo%2Fpublico');
    const res = await fetch(`${base}/api/analyze?repo=gitlab.com/grupo/publico`, {
      headers: { 'x-structcraft': '1' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { repo: string }).repo).toBe('gitlab.com/grupo/publico');
    expect(await (await fetch(`${base}/r/gitlab.com/grupo/publico`)).text()).toContain('structcraft-data');
    // /r/a/b/c não é do GitHub nem do GitLab
    expect((await fetch(`${base}/r/a/b/c`, { redirect: 'manual' })).status).toBe(302);
  });
});

function fakeReq(headers: Record<string, string>): IncomingMessage {
  return {
    headers,
    method: 'GET',
    url: '/',
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
}

/** Resposta mínima para chamar `handle` sem servidor HTTP. */
class FakeRes {
  status = 0;
  headers: Record<string, string | string[]> = {};
  setHeader(name: string, value: string | string[]) {
    this.headers[name.toLowerCase()] = value;
  }
  writeHead(status: number, headers?: Record<string, string>) {
    this.status = status;
    for (const [k, v] of Object.entries(headers ?? {})) this.headers[k.toLowerCase()] = v;
    return this;
  }
  end() {
    return this;
  }
}

async function browserOn(
  server: AuthServer,
  site: 'github' | 'gitlab',
  session?: string,
): Promise<{ session: string; accountId: string }> {
  const startReq = fakeReq(session ? { cookie: session } : {});
  (startReq as { url: string }).url = `/conta/entrar?com=${site}`;
  const start = new FakeRes();
  await server.handle(startReq, start as never);
  const location = new URL(String(start.headers['location']));
  const loginCookie = String(start.headers['set-cookie']).split(';')[0] ?? '';
  const backReq = fakeReq({ cookie: loginCookie });
  (backReq as { url: string }).url =
    `/auth/callback/${site}?code=codigo-do-${site}&state=${location.searchParams.get('state') ?? ''}`;
  const back = new FakeRes();
  await server.handle(backReq, back as never);
  expect(back.status).toBe(302);
  const cookies = back.headers['set-cookie'] as string[];
  const value = (cookies.find((c) => c.startsWith('__Host-sc_session=')) ?? '').split(';')[0] ?? '';
  const ctx = await server.session(fakeReq({ cookie: value }));
  return { session: value, accountId: ctx?.accountId ?? '' };
}

describe('peças do GitLab', () => {
  it('credencial do clone fica no cabeçalho, restrita ao gitlab.com', () => {
    const env = gitlabAuthEnv('glpat_segredo');
    expect(env['GIT_CONFIG_KEY_0']).toBe('http.https://gitlab.com/.extraHeader');
    expect(env['GIT_CONFIG_VALUE_0']).toBe(
      `Authorization: Basic ${Buffer.from('oauth2:glpat_segredo').toString('base64')}`,
    );
    expect(cloneAuthEnv({ owner: 'a', repo: 'b' }, 't')['GIT_CONFIG_KEY_0']).toBe(
      'http.https://github.com/.extraHeader',
    );
  });

  it('cliente do GitLab: PKCE, escopos de leitura, troca e renovação com os parâmetros certos', async () => {
    const posts: { url: string; body: URLSearchParams }[] = [];
    const gl = createGitLabOAuth(
      {
        clientId: 'gl-id',
        clientSecret: 'gl-segredo',
        redirectUri: 'https://structcraft.dev/auth/callback/gitlab',
      },
      (url, init) => {
        posts.push({ url, body: new URLSearchParams(typeof init?.body === 'string' ? init.body : '') });
        const refresh = posts.length > 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({ access_token: refresh ? 'b' : 'a', expires_in: 7200, refresh_token: 'r2' }),
            { status: 200 },
          ),
        );
      },
      () => 1_000,
    );
    const link = new URL(
      gl.authorizeUrl({
        state: 's',
        codeChallenge: 'c',
        redirectUri: 'https://structcraft.dev/auth/callback/gitlab',
      }),
    );
    expect(link.origin + link.pathname).toBe('https://gitlab.com/oauth/authorize');
    expect(link.searchParams.get('code_challenge_method')).toBe('S256');
    expect(link.searchParams.get('response_type')).toBe('code');
    expect(link.searchParams.get('scope')).toBe('read_user read_api read_repository');
    expect(await gl.exchangeCode('cod', 'ver', 'https://structcraft.dev/auth/callback/gitlab')).toEqual({
      accessToken: 'a',
      accessExpiresAt: 1_000 + 7_200_000,
      refreshToken: 'r2',
    });
    expect(posts[0]?.url).toBe('https://gitlab.com/oauth/token');
    expect(posts[0]?.body.get('grant_type')).toBe('authorization_code');
    expect(posts[0]?.body.get('code_verifier')).toBe('ver');
    expect((await gl.refresh('r1')).accessToken).toBe('b');
    expect(posts[1]?.body.get('grant_type')).toBe('refresh_token');
    expect(posts[1]?.body.get('refresh_token')).toBe('r1');
    expect(posts[1]?.body.get('redirect_uri')).toBe('https://structcraft.dev/auth/callback/gitlab');

    const refused = createGitLabOAuth({ clientId: 'c', clientSecret: 's', redirectUri: 'https://x' }, () =>
      Promise.resolve(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })),
    );
    await expect(refused.exchangeCode('x', 'v', 'https://x')).rejects.toThrow(/Conecte o GitLab de novo/);
  });

  it('cliente do GitLab: usuário, acesso ao projeto e lista paginada em ordem', async () => {
    const calls: { url: URL; auth: string | null }[] = [];
    const project = (i: number, prefix: string) => ({
      path_with_namespace: `${prefix}/p${String(i).padStart(3, '0')}`,
      visibility: i % 2 === 0 ? 'private' : 'public',
      default_branch: i === 0 ? null : 'main',
    });
    const gl = createGitLabOAuth(
      { clientId: 'c', clientSecret: 's', redirectUri: 'https://x' },
      (raw, init) => {
        const url = new URL(raw);
        calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
        if (url.pathname === '/api/v4/user')
          return Promise.resolve(new Response(JSON.stringify({ id: 5, username: 'gl' }), { status: 200 }));
        if (url.pathname.startsWith('/api/v4/projects/'))
          return Promise.resolve(
            new Response('{}', { status: url.pathname.includes('fechado') ? 404 : 200 }),
          );
        const page = url.searchParams.get('page');
        const body =
          page === '1'
            ? Array.from({ length: 100 }, (_, i) => project(i, 'zeta'))
            : [project(0, 'alfa/sub'), project(1, 'zeta')];
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      },
    );
    expect(await gl.user('t')).toEqual({ id: 5, login: 'gl' });
    expect(await gl.canRead('t', 'grupo/sub', 'app')).toBe(true);
    expect(calls.at(-1)?.url.pathname).toBe('/api/v4/projects/grupo%2Fsub%2Fapp');
    expect(await gl.canRead('t', 'grupo', 'fechado')).toBe(false);

    const all = await gl.repos('t', 1000);
    expect(all.truncated).toBe(false);
    // "zeta/p001" aparece nas duas páginas: entra uma vez
    expect(all.repos).toHaveLength(101);
    expect(all.repos[0]).toEqual({ repo: 'gitlab.com/alfa/sub/p000', private: true, defaultBranch: 'main' });
    expect(all.repos.map((r) => r.repo)).toEqual([...all.repos.map((r) => r.repo)].sort());
    const listing = calls.filter((c) => c.url.pathname === '/api/v4/projects');
    expect(listing[0]?.url.searchParams.get('membership')).toBe('true');
    expect(calls.every((c) => c.auth === 'Bearer t')).toBe(true);

    const few = await gl.repos('t', 10);
    expect(few.truncated).toBe(true);
    expect(few.repos).toHaveLength(10);

    const refused = createGitLabOAuth({ clientId: 'c', clientSecret: 's', redirectUri: 'https://x' }, () =>
      Promise.resolve(new Response('{}', { status: 401 })),
    );
    await expect(refused.repos('t', 10)).rejects.toThrow(/Conecte o GitLab de novo/);
  });
});
