import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startServe, type RunningServer } from '../../cli/serve.js';
import {
  bitbucketAuthEnv,
  cloneAuthEnv,
  parseRepo,
  parseSlug,
  RemoteError,
  repoSlug,
  repoUrl,
  viewPath,
} from '../../core/remote/github.js';
import { createBitbucketOAuth } from '../../mcp/auth/bitbucket.js';
import { AesGcmSealer, deriveKeys, s256 } from '../../mcp/auth/crypto.js';
import type { GitOAuth, OAuthTokens } from '../../mcp/auth/github.js';
import { MemoryKeyValueStore } from '../../mcp/auth/kv.js';
import { accountLoginPage, consentPage } from '../../mcp/auth/pages.js';
import { createAuthServer, type AuthServer } from '../../mcp/auth/server.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

/** Login com Bitbucket de ponta a ponta, com GitHub e Bitbucket falsos e repos git locais. */
const work = mkdtempSync(join(tmpdir(), 'structcraft-bitbucket-'));
const REDIRECT = 'https://cliente.example/callback';
const UUID = '{1a2b3c4d-0000-4000-8000-00000000abcd}';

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
  accessTtlMs = 2 * 60 * 60_000;

  constructor(
    private readonly name: 'github' | 'bitbucket',
    private readonly person: { id: number | string; login: string },
    private readonly list: { repo: string; private: boolean; defaultBranch: string }[],
  ) {}

  authorizeUrl(p: { state: string; codeChallenge: string }): string {
    const qs = new URLSearchParams({ state: p.state, code_challenge: p.codeChallenge });
    return `https://${this.name}.org/oauth/authorize?${qs.toString()}`;
  }
  exchangeCode(code: string): Promise<OAuthTokens> {
    if (code !== `codigo-do-${this.name}`) return Promise.reject(new RemoteError('recusado', 401));
    return Promise.resolve(this.tokens(`${this.name}_primeiro`));
  }
  refresh(): Promise<OAuthTokens> {
    this.refreshes++;
    return Promise.resolve(this.tokens(`${this.name}_renovado_${String(this.refreshes)}`));
  }
  user() {
    return Promise.resolve(this.person);
  }
  canRead() {
    return Promise.resolve(this.readable);
  }
  repos(_token: string, limit: number) {
    return Promise.resolve({ repos: this.list.slice(0, limit), truncated: this.list.length > limit });
  }
  private tokens(access: string): OAuthTokens {
    return {
      accessToken: access,
      accessExpiresAt: Date.now() + this.accessTtlMs,
      refreshToken: `${this.name}_r`,
    };
  }
}

const github = new FakeSite('github', { id: 4242, login: 'pessoa' }, [
  { repo: 'acme/api', private: true, defaultBranch: 'main' },
]);
const bitbucket = new FakeSite('bitbucket', { id: UUID, login: 'pessoa-bb' }, [
  { repo: 'bitbucket.org/equipe/app', private: true, defaultBranch: 'main' },
  { repo: 'bitbucket.org/equipe/publico', private: false, defaultBranch: 'main' },
]);
let running: RunningServer;
let auth: AuthServer;
let base: string;
const kv = new MemoryKeyValueStore();
const verifier = 'v'.repeat(64);

/** Cliente MCP: consentimento → Bitbucket → código → tokens do StructCraft. */
async function connectBitbucket(): Promise<string> {
  const reg = await fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Cliente de Teste', redirect_uris: [REDIRECT] }),
  });
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: s256(verifier),
    code_challenge_method: 'S256',
    state: 'estado',
  });
  const page = await (await fetch(`${base}/authorize?${qs.toString()}`)).text();
  expect(page).toContain('Continuar com Bitbucket');
  expect(page).not.toContain('Continuar com GitLab');
  const start = /href="([^"]*\/auth\/bitbucket\/start\?p=[^"]+)"/.exec(page)?.[1] ?? '';
  const toSite = await fetch(start, { redirect: 'manual' });
  const siteUrl = new URL(toSite.headers.get('location') ?? '');
  expect(siteUrl.origin).toBe('https://bitbucket.org');
  const cookie = (toSite.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const back = await fetch(
    `${base}/auth/callback/bitbucket?code=codigo-do-bitbucket&state=${siteUrl.searchParams.get('state') ?? ''}`,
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

beforeAll(async () => {
  makeRepo('equipe/app', 'layers');
  makeRepo('equipe/publico', 'minimal-cycle');
  const probe = await startServe({ port: 0, host: '127.0.0.1' });
  const port = new URL(probe.url).port;
  await probe.close();
  base = `http://127.0.0.1:${port}`;
  const keys = deriveKeys(Buffer.alloc(32, 5));
  auth = createAuthServer({
    issuer: base,
    kv,
    sealer: new AesGcmSealer(keys.sealing),
    signingKey: keys.signing,
    github,
    bitbucket,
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

describe('login com Bitbucket', () => {
  it('conecta pelo Bitbucket, analisa um repositório privado e lista os repositórios', async () => {
    expect(auth.providers).toEqual(['github', 'bitbucket']);
    const access = await connectBitbucket();
    expect(await kv.get(`bbuser#${UUID}`)).toMatch(/^a_/);

    const scan = await call(access, 'structcraft_scan', { repo: 'https://bitbucket.org/equipe/app' });
    expect(scan.isError).toBeFalsy();
    expect(scan.structuredContent?.['repo']).toBe('bitbucket.org/equipe/app');

    const account = await call(access, 'structcraft_account', {});
    expect(account.structuredContent?.['bitbucket']).toEqual({ login: 'pessoa-bb', conectado: true });
    expect(account.structuredContent?.['conectarMais']).toEqual({ sites: ['github'], url: `${base}/conta` });
    expect(String(account.structuredContent?.['mensagem'])).toContain('No Bitbucket');

    const repos = await call(access, 'structcraft_list_repos', {});
    expect(repos.structuredContent?.['repositorios']).toEqual([
      { repo: 'bitbucket.org/equipe/app', privado: true, branchPadrao: 'main' },
      { repo: 'bitbucket.org/equipe/publico', privado: false, branchPadrao: 'main' },
    ]);

    const other = await call(access, 'structcraft_scan', { repo: 'acme/api' });
    expect(other.isError).toBe(true);
    expect(other.content[0]?.text).toContain('Conecte o GitHub');
  });

  it('o token e a renovação seguem o site do repositório', async () => {
    bitbucket.accessTtlMs = 60_000;
    const access = await connectBitbucket();
    bitbucket.accessTtlMs = 2 * 60 * 60_000;
    const ctx = await auth.authenticate({
      headers: { authorization: `Bearer ${access}` },
    } as IncomingMessage);
    expect(ctx?.logins).toEqual({ bitbucket: 'pessoa-bb' });
    const ref = { owner: 'equipe', repo: 'app', host: 'bitbucket.org' as const };
    const before = bitbucket.refreshes;
    expect(await ctx?.access.token(ref)).toBe(`bitbucket_renovado_${String(before + 1)}`);
    expect(await ctx?.access.token(ref)).toBe(`bitbucket_renovado_${String(before + 1)}`);
    bitbucket.readable = false;
    expect(await ctx?.access.canRead(ref)).toBe(false);
    bitbucket.readable = true;
  });

  it('página da conta oferece o Bitbucket e abre repositório público sem login', async () => {
    const page = await (await fetch(`${base}/conta`)).text();
    expect(page).toContain('href="/conta/entrar?com=bitbucket"');
    expect(page).toContain('Entrar com Bitbucket');
    expect((await fetch(`${base}/conta/entrar?com=gitlab`)).status).toBe(404);
    const start = await fetch(`${base}/conta/entrar?com=bitbucket`, { redirect: 'manual' });
    expect(new URL(start.headers.get('location') ?? '').origin).toBe('https://bitbucket.org');

    const view = await fetch(`${base}/r/bitbucket.org/equipe/publico`);
    expect(await view.text()).toContain('/api/analyze?repo=bitbucket.org%2Fequipe%2Fpublico');
    const res = await fetch(`${base}/api/analyze?repo=bitbucket.org/equipe/publico`, {
      headers: { 'x-structcraft': '1' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { repo: string }).repo).toBe('bitbucket.org/equipe/publico');
    expect((await fetch(`${base}/r/bitbucket.org/equipe/publico/extra`, { redirect: 'manual' })).status).toBe(
      302,
    );
  });
});

describe('peças do Bitbucket', () => {
  it('lê endereços do Bitbucket e volta pelo slug', () => {
    expect(parseRepo('https://ana@bitbucket.org/equipe/app.git')).toEqual({
      owner: 'equipe',
      repo: 'app',
      host: 'bitbucket.org',
    });
    const branch = parseRepo('bitbucket.org/equipe/app/src/feat/x');
    expect(branch).toEqual({ owner: 'equipe', repo: 'app', ref: 'feat/x', host: 'bitbucket.org' });
    expect(parseRepo('https://bitbucket.org/equipe/app/branch/dev')).toMatchObject({ ref: 'dev' });
    expect(parseRepo('https://bitbucket.org/equipe/app/pull-requests/3')).toEqual({
      owner: 'equipe',
      repo: 'app',
      host: 'bitbucket.org',
    });
    expect(repoSlug(branch)).toBe('bitbucket.org/equipe/app@feat/x');
    expect(parseSlug(repoSlug(branch))).toEqual(branch);
    expect(viewPath(branch)).toBe('/r/bitbucket.org/equipe/app?ref=feat%2Fx');
    expect(repoUrl(branch)).toBe('https://bitbucket.org/equipe/app');
    for (const bad of ['bitbucket.org/equipe', 'bitbucket.org/-x/app', 'bitbucket.org/a/b/src/..'])
      expect(() => parseRepo(bad)).toThrow();
  });

  it('credencial do clone fica no cabeçalho, restrita ao bitbucket.org', () => {
    const env = bitbucketAuthEnv('tok');
    expect(env['GIT_CONFIG_KEY_0']).toBe('http.https://bitbucket.org/.extraHeader');
    expect(env['GIT_CONFIG_VALUE_0']).toBe(
      `Authorization: Basic ${Buffer.from('x-token-auth:tok').toString('base64')}`,
    );
    expect(cloneAuthEnv({ owner: 'a', repo: 'b', host: 'bitbucket.org' }, 'tok')).toEqual(env);
  });

  it('páginas listam todos os sites ligados', () => {
    const consent = consentPage({
      clientName: 'X',
      redirectHost: 'x.example',
      continueUrl: '/g',
      others: [
        { name: 'GitLab', url: '/l' },
        { name: 'Bitbucket', url: '/b' },
      ],
      denyUrl: '/d',
    });
    expect(consent).toContain('Nada é alterado no GitHub, no GitLab ou no Bitbucket');
    expect(consent).toContain('Continuar com Bitbucket');
    const login = accountLoginPage('/e', [{ name: 'Bitbucket', url: '/b' }]);
    expect(login).toContain('repositórios do GitHub e do Bitbucket que');
    expect(login).toContain('Nada é alterado no GitHub nem no Bitbucket');
    expect(accountLoginPage('/e')).toContain('Nada é alterado no GitHub, e');
  });

  it('cliente do Bitbucket: autoriza no consumidor, troca e renova com Basic', async () => {
    const posts: { url: string; auth: string | null; body: URLSearchParams }[] = [];
    const bb = createBitbucketOAuth(
      { clientId: 'bb-key', clientSecret: 'bb-segredo' },
      (url, init) => {
        posts.push({
          url,
          auth: new Headers(init?.headers).get('authorization'),
          body: new URLSearchParams(typeof init?.body === 'string' ? init.body : ''),
        });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: posts.length > 1 ? 'b' : 'a',
              expires_in: 7200,
              refresh_token: 'r',
            }),
            { status: 200 },
          ),
        );
      },
      () => 1_000,
    );
    const link = new URL(
      bb.authorizeUrl({ state: 's', codeChallenge: 'c', redirectUri: 'https://ignorado' }),
    );
    expect(link.origin + link.pathname).toBe('https://bitbucket.org/site/oauth2/authorize');
    expect(link.searchParams.get('response_type')).toBe('code');
    expect(link.searchParams.get('state')).toBe('s');
    expect(link.searchParams.has('redirect_uri')).toBe(false);
    expect(await bb.exchangeCode('cod', 'ver', 'https://ignorado')).toEqual({
      accessToken: 'a',
      accessExpiresAt: 1_000 + 7_200_000,
      refreshToken: 'r',
    });
    expect(posts[0]?.url).toBe('https://bitbucket.org/site/oauth2/access_token');
    expect(posts[0]?.auth).toBe(`Basic ${Buffer.from('bb-key:bb-segredo').toString('base64')}`);
    expect(posts[0]?.body.get('grant_type')).toBe('authorization_code');
    expect(posts[0]?.body.get('code')).toBe('cod');
    expect(posts[0]?.body.has('client_secret')).toBe(false);
    expect(posts[0]?.body.has('redirect_uri')).toBe(false);
    expect((await bb.refresh('r1')).accessToken).toBe('b');
    expect(posts[1]?.body.get('grant_type')).toBe('refresh_token');
    expect(posts[1]?.body.get('refresh_token')).toBe('r1');

    const refused = createBitbucketOAuth({ clientId: 'c', clientSecret: 's' }, () =>
      Promise.resolve(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })),
    );
    await expect(refused.exchangeCode('x', 'v', '')).rejects.toThrow(/Conecte o Bitbucket de novo/);
  });

  it('cliente do Bitbucket: usuário, acesso e lista por workspace, seguindo só o next da API', async () => {
    const calls: { url: URL; auth: string | null }[] = [];
    const repo = (ws: string, slug: string, extra: Record<string, unknown> = {}) => ({
      slug,
      full_name: `${ws}/${slug}`,
      is_private: true,
      mainbranch: { name: 'main' },
      workspace: { slug: ws },
      ...extra,
    });
    const bb = createBitbucketOAuth({ clientId: 'c', clientSecret: 's' }, (raw, init) => {
      const url = new URL(raw);
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      if (url.pathname === '/2.0/user') return ok({ uuid: UUID, nickname: 'apelido', account_id: '557' });
      if (url.pathname === '/2.0/user/workspaces')
        return ok({ values: [{ workspace: { slug: 'zeta' } }, { workspace: { slug: 'alfa' } }] });
      if (url.pathname === '/2.0/repositories/alfa')
        return url.searchParams.get('page') === '2'
          ? ok({ values: [repo('alfa', 'b', { mainbranch: null, is_private: false })] })
          : ok({
              values: [repo('alfa', 'a')],
              next: 'https://api.bitbucket.org/2.0/repositories/alfa?role=member&page=2',
            });
      if (url.pathname === '/2.0/repositories/zeta')
        return ok({ values: [repo('zeta', 'z')], next: 'https://evil.example/2.0/roubar' });
      if (url.pathname.startsWith('/2.0/repositories/equipe/'))
        return Promise.resolve(new Response('{}', { status: url.pathname.endsWith('fechado') ? 404 : 200 }));
      return Promise.resolve(new Response('{}', { status: 500 }));
    });
    expect(await bb.user('t')).toEqual({ id: UUID, login: 'apelido' });
    expect(await bb.canRead('t', 'equipe', 'app')).toBe(true);
    expect(await bb.canRead('t', 'equipe', 'fechado')).toBe(false);

    const all = await bb.repos('t', 1000);
    expect(all).toEqual({
      repos: [
        { repo: 'bitbucket.org/alfa/a', private: true, defaultBranch: 'main' },
        { repo: 'bitbucket.org/alfa/b', private: false, defaultBranch: 'main' },
        { repo: 'bitbucket.org/zeta/z', private: true, defaultBranch: 'main' },
      ],
      truncated: false,
    });
    expect(calls.some((c) => c.url.hostname === 'evil.example')).toBe(false);
    const listing = calls.find((c) => c.url.pathname === '/2.0/repositories/alfa');
    expect(listing?.url.searchParams.get('role')).toBe('member');
    expect(calls.every((c) => c.auth === 'Bearer t')).toBe(true);

    const few = await bb.repos('t', 2);
    expect(few.truncated).toBe(true);
    expect(few.repos).toHaveLength(2);

    const refused = createBitbucketOAuth({ clientId: 'c', clientSecret: 's' }, () =>
      Promise.resolve(new Response('{}', { status: 401 })),
    );
    await expect(refused.repos('t', 10)).rejects.toThrow(/Conecte o Bitbucket de novo/);
  });
});
