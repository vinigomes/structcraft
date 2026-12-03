import type { IncomingMessage, ServerResponse } from 'node:http';

import { OAuthClientMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js';

import {
  RemoteError,
  ACCOUNT_SCOPE_PREFIX,
  type RepoAccess,
  type RepoRef,
} from '../../core/remote/github.js';
import { isClientIdUrl, type DocumentFetcher } from './cimd.js';
import { randomToken, s256, safeEqual, sha256, sign, type Sealer } from './crypto.js';
import type { GitHubOAuth, GitHubTokens, RepoList } from './github.js';
import { getJson, putJson, takeJson, type KeyValueStore } from './kv.js';
import { consentPage, errorPage, PAGE_HEADERS } from './pages.js';

/**
 * Servidor de autorização OAuth 2.1 do StructCraft para clientes MCP (Claude, ChatGPT, Claude
 * Code). O StructCraft emite os próprios tokens, com público `<emissor>/mcp`; por trás, guarda
 * cifrado o token do GitHub de cada conta, que nunca sai do servidor.
 *
 * Fluxo: /authorize valida cliente, redirect, PKCE e resource → página de consentimento →
 * GitHub → /auth/callback/github → código de uso único para o cliente → /token.
 */

export const SCOPE = 'structcraft:read';
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const CODE_TTL_MS = 10 * 60_000;
const PENDING_TTL_MS = 15 * 60_000;
const DCR_TTL_MS = 180 * 24 * 60 * 60_000;
const VIEW_TTL_MS = 15 * 60_000;
/** Sessão da página da conta no navegador. */
const SESSION_TTL_MS = 12 * 60 * 60_000;
/** Renova o token do GitHub um pouco antes de vencer. */
const GITHUB_REFRESH_MARGIN_MS = 5 * 60_000;
const CIMD_CACHE_MS = 60 * 60_000;

export interface AuthServerOptions {
  /** URL pública do serviço, sem barra no fim (ex.: https://structcraft.dev). */
  issuer: string;
  kv: KeyValueStore;
  sealer: Sealer;
  /** Chave para assinar links da interface. */
  signingKey: Buffer;
  github: GitHubOAuth;
  fetchClientDocument: DocumentFetcher;
  now?: () => number;
}

export interface ClientRecord {
  client_id: string;
  client_name?: string;
  redirect_uris: string[];
  kind: 'cimd' | 'dcr';
  client_id_issued_at?: number;
}

/** Login pela página da conta (sem cliente MCP): só o PKCE do GitHub. */
interface BrowserLogin {
  verifier: string;
}

interface BrowserSession {
  accountId: string;
  expiresAt: number;
}

interface PendingAuthorization {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  github?: { state: string; verifier: string };
}

interface CodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  accountId: string;
  scopes: string[];
}

interface IssuedToken {
  kind: 'access' | 'refresh';
  clientId: string;
  accountId: string;
  scopes: string[];
  expiresAt: number;
}

interface GitHubLink {
  userId: number;
  login: string;
  access: string;
  accessExpiresAt?: number;
  refresh?: string;
  refreshExpiresAt?: number;
}

export interface Account {
  id: string;
  createdAt: number;
  github?: GitHubLink;
}

/** Quem está chamando o MCP, já autenticado. */
export interface AccountContext {
  accountId: string;
  login: string;
  /** Acesso aos repositórios da pessoa, para o `RemoteAnalyzer`. */
  access: RepoAccess;
  /** Repositórios que a pessoa alcança pelo app do StructCraft. */
  listRepos(limit: number): Promise<RepoList>;
  /** Link para instalar o app do StructCraft no GitHub em mais repositórios. */
  installUrl?: string;
}

export interface AuthServer {
  /** Atende as rotas do login. `false` = a rota não é do login. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** Valida o bearer token de uma chamada ao MCP. */
  authenticate(req: IncomingMessage): Promise<AccountContext | undefined>;
  /** Conta da sessão do navegador (página da conta), se houver. */
  session(req: IncomingMessage): Promise<AccountContext | undefined>;
  /** Responde 401 com o cabeçalho que leva o cliente a descobrir o login. */
  challenge(req: IncomingMessage, res: ServerResponse): void;
  /** Link pessoal e temporário para a interface de um resultado da conta. */
  viewLink(storeKey: string): string;
  /** Chave do resultado de um link de interface, se a assinatura e o prazo valerem. */
  openViewLink(token: string): string | undefined;
  readonly mcpUrl: string;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Redirect pedido bate com o registrado? Loopback aceita qualquer porta (RFC 8252). */
export function redirectMatches(requested: string, registered: string): boolean {
  if (requested === registered) return true;
  let a: URL;
  let b: URL;
  try {
    a = new URL(requested);
    b = new URL(registered);
  } catch {
    return false;
  }
  return (
    a.protocol === 'http:' &&
    b.protocol === 'http:' &&
    LOOPBACK.has(a.hostname) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search
  );
}

/** Redirects aceitos no registro: https, ou http só em loopback (clientes de linha de comando). */
function acceptableRedirect(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && LOOPBACK.has(url.hostname);
  } catch {
    return false;
  }
}

export function createAuthServer(options: AuthServerOptions): AuthServer {
  const issuer = options.issuer.replace(/\/$/, '');
  const mcpUrl = `${issuer}/mcp`;
  const prmUrl = `${issuer}/.well-known/oauth-protected-resource`;
  const callbackUrl = `${issuer}/auth/callback/github`;
  const now = options.now ?? Date.now;
  const { kv, sealer, github } = options;
  const cimdCache = new Map<string, { at: number; client: ClientRecord }>();
  const limiter = new Limiter(now);

  const authServerMetadata = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    revocation_endpoint: `${issuer}/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
  const resourceMetadata = {
    resource: mcpUrl,
    authorization_servers: [issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'StructCraft',
  };

  async function getClient(clientId: string): Promise<ClientRecord | undefined> {
    if (isClientIdUrl(clientId)) {
      const cached = cimdCache.get(clientId);
      if (cached && now() - cached.at < CIMD_CACHE_MS) return cached.client;
      let text: string;
      try {
        text = await options.fetchClientDocument(clientId);
      } catch {
        return undefined;
      }
      const client = parseClientDocument(clientId, text);
      if (!client) return undefined;
      cimdCache.set(clientId, { at: now(), client });
      if (cimdCache.size > 200) cimdCache.clear();
      return client;
    }
    if (!clientId.startsWith('dcr_')) return undefined;
    return getJson<ClientRecord>(kv, `client#${clientId}`);
  }

  async function issueTokens(clientId: string, accountId: string, scopes: string[]) {
    const access = `sc_at_${randomToken()}`;
    const refresh = `sc_rt_${randomToken()}`;
    const at = now();
    const base = { clientId, accountId, scopes };
    await putJson(
      kv,
      `token#${sha256(access)}`,
      { ...base, kind: 'access', expiresAt: at + ACCESS_TTL_S * 1000 } satisfies IssuedToken,
      at + ACCESS_TTL_S * 1000,
    );
    await putJson(
      kv,
      `token#${sha256(refresh)}`,
      { ...base, kind: 'refresh', expiresAt: at + REFRESH_TTL_S * 1000 } satisfies IssuedToken,
      at + REFRESH_TTL_S * 1000,
    );
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_S,
      refresh_token: refresh,
      scope: scopes.join(' '),
    };
  }

  // ---- rotas ----

  async function authorize(res: ServerResponse, params: URLSearchParams): Promise<Sent> {
    const clientId = params.get('client_id') ?? '';
    const client = clientId ? await getClient(clientId) : undefined;
    if (!client)
      return html(res, 400, errorPage('Aplicativo desconhecido. Tente conectar de novo pelo aplicativo.'));

    const requested = params.get('redirect_uri');
    let redirectUri: string | undefined;
    if (requested !== null) {
      redirectUri = client.redirect_uris.find((r) => redirectMatches(requested, r)) ? requested : undefined;
    } else if (client.redirect_uris.length === 1) {
      redirectUri = client.redirect_uris[0];
    }
    if (!redirectUri)
      return html(res, 400, errorPage('Endereço de retorno não registrado para este aplicativo.'));

    const state = params.get('state') ?? undefined;
    const fail = (error: string, description: string) =>
      redirect(res, withParams(redirectUri, { error, error_description: description, state, iss: issuer }));

    if (params.get('response_type') !== 'code')
      return fail('unsupported_response_type', 'Use response_type=code.');
    const challenge = params.get('code_challenge') ?? '';
    if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge))
      return fail('invalid_request', 'PKCE com S256 é obrigatório.');
    const resource = params.get('resource');
    if (resource !== null && resource.replace(/\/$/, '') !== mcpUrl)
      return fail('invalid_target', `O recurso deste servidor é ${mcpUrl}.`);
    const scopes = (params.get('scope') ?? SCOPE).split(' ').filter(Boolean);
    if (scopes.some((s) => s !== SCOPE)) return fail('invalid_scope', `Escopo aceito: ${SCOPE}.`);

    const pending: PendingAuthorization = {
      id: randomToken(24),
      clientId: client.client_id,
      clientName: client.client_name ?? new URL(redirectUri).hostname,
      redirectUri,
      codeChallenge: challenge,
      ...(state !== undefined ? { state } : {}),
      scopes: [SCOPE],
    };
    await putJson(kv, `pending#${pending.id}`, pending, now() + PENDING_TTL_MS);
    return html(
      res,
      200,
      consentPage({
        clientName: pending.clientName,
        redirectHost: new URL(redirectUri).host,
        continueUrl: `${issuer}/auth/github/start?p=${pending.id}`,
        denyUrl: `${issuer}/auth/deny?p=${pending.id}`,
      }),
    );
  }

  const secureCookie = issuer.startsWith('https://');
  const cookieName = secureCookie ? '__Host-sc_login' : 'sc_login';

  const sessionCookie = secureCookie ? '__Host-sc_session' : 'sc_session';
  const cookie = (name: string, value: string, maxAgeS: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(maxAgeS)}${secureCookie ? '; Secure' : ''}`;

  /** Entrar pela página da conta: vai direto ao GitHub, sem cliente MCP no meio. */
  async function startBrowserLogin(res: ServerResponse): Promise<Sent> {
    const state = randomToken(24);
    const verifier = randomToken(48);
    await putJson(kv, `browserlogin#${state}`, { verifier } satisfies BrowserLogin, now() + PENDING_TTL_MS);
    res.setHeader('set-cookie', cookie(cookieName, state, 900));
    return redirect(
      res,
      options.github.authorizeUrl({ state, codeChallenge: s256(verifier), redirectUri: callbackUrl }),
    );
  }

  async function browserCallback(
    res: ServerResponse,
    params: URLSearchParams,
    login: BrowserLogin,
  ): Promise<Sent> {
    const code = params.get('code');
    if (!code) return redirect(res, `${issuer}/conta`);
    let accountId: string;
    try {
      const tokens = await github.exchangeCode(code, login.verifier, callbackUrl);
      const user = await github.user(tokens.accessToken);
      accountId = await linkAccount(user, tokens);
    } catch {
      return html(res, 502, errorPage('Falha ao falar com o GitHub. Tente entrar de novo.'));
    }
    const value = randomToken();
    const expiresAt = now() + SESSION_TTL_MS;
    await putJson(kv, `session#${sha256(value)}`, { accountId, expiresAt } satisfies BrowserSession, expiresAt);
    res.setHeader('set-cookie', [
      cookie(cookieName, '', 0),
      cookie(sessionCookie, value, SESSION_TTL_MS / 1000),
    ]);
    return redirect(res, `${issuer}/conta`);
  }

  /** Sair: só por POST vindo do próprio site (o cookie é SameSite=Lax e a origem é conferida). */
  async function logout(req: IncomingMessage, res: ServerResponse): Promise<Sent> {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== new URL(issuer).origin)
      return html(res, 403, errorPage('Pedido de outro site recusado.'));
    const value = readCookie(req, sessionCookie);
    if (value) await kv.delete(`session#${sha256(value)}`);
    res.setHeader('set-cookie', cookie(sessionCookie, '', 0));
    res.writeHead(303, { location: `${issuer}/conta`, 'cache-control': 'no-store' });
    res.end();
    return true;
  }

  /**
   * A ligação usuário do GitHub → conta é gravada primeiro e só se não existe: dois logins
   * simultâneos da mesma pessoa (em instâncias diferentes) caem na mesma conta.
   */
  async function linkAccount(user: { id: number; login: string }, tokens: GitHubTokens): Promise<string> {
    const candidate = `a_${randomToken(16)}`;
    const existing = await kv.putIfAbsent(`ghuser#${String(user.id)}`, candidate);
    const accountId = existing ?? candidate;
    const account: Account = (existing ? await getJson<Account>(kv, `account#${existing}`) : undefined) ?? {
      id: accountId,
      createdAt: now(),
    };
    account.github = await sealLink(accountId, user, tokens);
    await putJson(kv, `account#${accountId}`, account);
    return accountId;
  }

  function contextFor(account: Account & { github: GitHubLink }): AccountContext {
    const accountId = account.id;
    const access: RepoAccess = {
      scope: `${ACCOUNT_SCOPE_PREFIX}${accountId}`,
      token: () => githubToken(accountId),
      canRead: async (ref: RepoRef) => github.canRead(await githubToken(accountId), ref.owner, ref.repo),
    };
    return {
      accountId,
      login: account.github.login,
      access,
      listRepos: async (limit: number) => github.repos(await githubToken(accountId), limit),
      ...(github.installUrl ? { installUrl: github.installUrl } : {}),
    };
  }

  async function startGitHub(res: ServerResponse, pendingId: string): Promise<Sent> {
    const pending = await getJson<PendingAuthorization>(kv, `pending#${pendingId}`);
    if (!pending)
      return html(res, 400, errorPage('O pedido de conexão expirou. Comece de novo pelo aplicativo.'));
    const github = { state: randomToken(24), verifier: randomToken(48) };
    await putJson(kv, `pending#${pending.id}`, { ...pending, github }, now() + PENDING_TTL_MS);
    await kv.put(`ghstate#${github.state}`, pending.id, now() + PENDING_TTL_MS);
    // amarra a volta do GitHub ao navegador que começou o login
    res.setHeader(
      'set-cookie',
      `${cookieName}=${github.state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=900${secureCookie ? '; Secure' : ''}`,
    );
    return redirect(
      res,
      options.github.authorizeUrl({
        state: github.state,
        codeChallenge: s256(github.verifier),
        redirectUri: callbackUrl,
      }),
    );
  }

  async function deny(res: ServerResponse, pendingId: string): Promise<Sent> {
    const pending = await takeJson<PendingAuthorization>(kv, `pending#${pendingId}`);
    if (!pending) return html(res, 400, errorPage('O pedido de conexão expirou.'));
    return redirect(
      res,
      withParams(pending.redirectUri, { error: 'access_denied', state: pending.state, iss: issuer }),
    );
  }

  async function githubCallback(
    req: IncomingMessage,
    res: ServerResponse,
    params: URLSearchParams,
  ): Promise<Sent> {
    const ghState = params.get('state') ?? '';
    res.setHeader(
      'set-cookie',
      `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookie ? '; Secure' : ''}`,
    );
    if (!ghState || !safeEqual(readCookie(req, cookieName) ?? '', ghState))
      return html(res, 400, errorPage('Comece a conexão de novo pelo aplicativo, no mesmo navegador.'));
    const browserLogin = await takeJson<BrowserLogin>(kv, `browserlogin#${ghState}`);
    if (browserLogin) return browserCallback(res, params, browserLogin);
    const pendingId = await kv.take(`ghstate#${ghState}`);
    const pending = pendingId ? await takeJson<PendingAuthorization>(kv, `pending#${pendingId}`) : undefined;
    if (!pending?.github || !safeEqual(pending.github.state, ghState))
      return html(res, 400, errorPage('O pedido de conexão expirou. Comece de novo pelo aplicativo.'));
    const back = (extra: Record<string, string | undefined>) =>
      redirect(res, withParams(pending.redirectUri, { ...extra, state: pending.state, iss: issuer }));

    const code = params.get('code');
    if (!code) return back({ error: 'access_denied', error_description: 'O GitHub não autorizou.' });
    let tokens: GitHubTokens;
    let user: { id: number; login: string };
    try {
      tokens = await github.exchangeCode(code, pending.github.verifier, callbackUrl);
      user = await github.user(tokens.accessToken);
    } catch {
      return back({ error: 'server_error', error_description: 'Falha ao falar com o GitHub.' });
    }

    const accountId = await linkAccount(user, tokens);

    const authCode = randomToken();
    await putJson(
      kv,
      `code#${sha256(authCode)}`,
      {
        clientId: pending.clientId,
        redirectUri: pending.redirectUri,
        codeChallenge: pending.codeChallenge,
        accountId,
        scopes: pending.scopes,
      } satisfies CodeRecord,
      now() + CODE_TTL_MS,
    );
    return back({ code: authCode });
  }

  async function sealLink(
    accountId: string,
    user: { id: number; login: string },
    tokens: GitHubTokens,
  ): Promise<GitHubLink> {
    return {
      userId: user.id,
      login: user.login,
      access: await sealer.seal(tokens.accessToken, `github-access:${accountId}`),
      ...(tokens.accessExpiresAt !== undefined ? { accessExpiresAt: tokens.accessExpiresAt } : {}),
      ...(tokens.refreshToken
        ? { refresh: await sealer.seal(tokens.refreshToken, `github-refresh:${accountId}`) }
        : {}),
      ...(tokens.refreshExpiresAt !== undefined ? { refreshExpiresAt: tokens.refreshExpiresAt } : {}),
    };
  }

  async function token(res: ServerResponse, form: URLSearchParams): Promise<Sent> {
    const error = (status: number, code: string, description: string) =>
      json(res, status, { error: code, error_description: description });
    const clientId = form.get('client_id') ?? '';
    const client = clientId ? await getClient(clientId) : undefined;
    if (!client) return error(401, 'invalid_client', 'Cliente desconhecido.');
    const resource = form.get('resource');
    if (resource !== null && resource.replace(/\/$/, '') !== mcpUrl)
      return error(400, 'invalid_target', `O recurso deste servidor é ${mcpUrl}.`);

    switch (form.get('grant_type')) {
      case 'authorization_code': {
        const code = form.get('code') ?? '';
        const verifier = form.get('code_verifier') ?? '';
        const record = code ? await takeJson<CodeRecord>(kv, `code#${sha256(code)}`) : undefined;
        if (!record || record.clientId !== client.client_id)
          return error(400, 'invalid_grant', 'Código inválido ou já usado.');
        const redirectUri = form.get('redirect_uri');
        if (redirectUri !== null && redirectUri !== record.redirectUri)
          return error(400, 'invalid_grant', 'redirect_uri diferente do pedido.');
        if (!verifier || !safeEqual(s256(verifier), record.codeChallenge))
          return error(400, 'invalid_grant', 'code_verifier não confere.');
        return json(res, 200, await issueTokens(client.client_id, record.accountId, record.scopes));
      }
      case 'refresh_token': {
        const refresh = form.get('refresh_token') ?? '';
        // rotativo: o refresh usado deixa de valer
        const record = refresh ? await takeJson<IssuedToken>(kv, `token#${sha256(refresh)}`) : undefined;
        if (
          !record ||
          record.kind !== 'refresh' ||
          record.clientId !== client.client_id ||
          record.expiresAt <= now()
        )
          return error(400, 'invalid_grant', 'Refresh token inválido.');
        if (!(await getJson<Account>(kv, `account#${record.accountId}`)))
          return error(400, 'invalid_grant', 'Conta removida.');
        return json(res, 200, await issueTokens(client.client_id, record.accountId, record.scopes));
      }
      default:
        return error(400, 'unsupported_grant_type', 'Use authorization_code ou refresh_token.');
    }
  }

  async function revoke(res: ServerResponse, form: URLSearchParams): Promise<Sent> {
    const value = form.get('token') ?? '';
    const clientId = form.get('client_id') ?? '';
    if (value) {
      const key = `token#${sha256(value)}`;
      const record = await getJson<IssuedToken>(kv, key);
      if (record && record.clientId === clientId) await kv.delete(key);
    }
    res.writeHead(200, { 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    res.end();
    return true;
  }

  async function register(res: ServerResponse, body: string): Promise<Sent> {
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return json(res, 400, { error: 'invalid_client_metadata', error_description: 'JSON inválido.' });
    }
    const parsed = OAuthClientMetadataSchema.safeParse(raw);
    if (!parsed.success)
      return json(res, 400, { error: 'invalid_client_metadata', error_description: 'Metadados inválidos.' });
    const meta = parsed.data;
    if (meta.token_endpoint_auth_method && meta.token_endpoint_auth_method !== 'none')
      return json(res, 400, {
        error: 'invalid_client_metadata',
        error_description: 'Só clientes públicos (token_endpoint_auth_method=none).',
      });
    if (meta.redirect_uris.length === 0 || !meta.redirect_uris.every(acceptableRedirect))
      return json(res, 400, {
        error: 'invalid_redirect_uri',
        error_description: 'Use https, ou http só em localhost.',
      });
    const client: ClientRecord = {
      client_id: `dcr_${randomToken(16)}`,
      ...(meta.client_name ? { client_name: meta.client_name.slice(0, 80) } : {}),
      redirect_uris: meta.redirect_uris,
      kind: 'dcr',
      client_id_issued_at: Math.floor(now() / 1000),
    };
    await putJson(kv, `client#${client.client_id}`, client, now() + DCR_TTL_MS);
    return json(res, 201, {
      client_id: client.client_id,
      client_id_issued_at: client.client_id_issued_at,
      ...(client.client_name ? { client_name: client.client_name } : {}),
      redirect_uris: client.redirect_uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
  }

  // ---- token do GitHub da conta ----

  async function githubToken(accountId: string): Promise<string> {
    const account = await getJson<Account>(kv, `account#${accountId}`);
    const link = account?.github;
    if (!account || !link)
      throw new RemoteError('Conecte o GitHub para analisar repositórios privados.', 401);
    const fresh =
      link.accessExpiresAt === undefined || link.accessExpiresAt - GITHUB_REFRESH_MARGIN_MS > now();
    if (fresh) return sealer.open(link.access, `github-access:${accountId}`);
    if (!link.refresh || (link.refreshExpiresAt !== undefined && link.refreshExpiresAt <= now()))
      throw new RemoteError('A conexão com o GitHub venceu. Conecte de novo.', 401);
    let refreshed: GitHubTokens;
    try {
      refreshed = await github.refresh(await sealer.open(link.refresh, `github-refresh:${accountId}`));
    } catch (error) {
      // O refresh token do GitHub é de uso único: se outra instância renovou no mesmo instante,
      // a conta já tem o token novo.
      const latest = (await getJson<Account>(kv, `account#${accountId}`))?.github;
      if (latest?.accessExpiresAt !== undefined && latest.accessExpiresAt - GITHUB_REFRESH_MARGIN_MS > now())
        return sealer.open(latest.access, `github-access:${accountId}`);
      throw error;
    }
    account.github = await sealLink(accountId, { id: link.userId, login: link.login }, refreshed);
    await putJson(kv, `account#${accountId}`, account);
    return refreshed.accessToken;
  }

  return {
    mcpUrl,

    async handle(req, res) {
      const url = new URL(req.url ?? '/', 'http://local');
      const path = url.pathname;
      const method = req.method ?? 'GET';
      const ip = clientIp(req);

      if (
        path === '/.well-known/oauth-protected-resource' ||
        path === '/.well-known/oauth-protected-resource/mcp'
      ) {
        json(res, 200, resourceMetadata, true);
        return true;
      }
      if (path === '/.well-known/oauth-authorization-server') {
        json(res, 200, authServerMetadata, true);
        return true;
      }
      const routes = [
        '/authorize',
        '/token',
        '/register',
        '/revoke',
        '/auth/github/start',
        '/auth/deny',
        '/auth/callback/github',
        '/conta/entrar',
        '/conta/sair',
      ];
      if (!routes.includes(path)) return false;

      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'POST, GET, OPTIONS',
          'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version',
          'access-control-max-age': '600',
        });
        res.end();
        return true;
      }
      if (!limiter.take(`${path}|${ip}`, path === '/register' ? 20 : 120)) {
        json(
          res,
          429,
          { error: 'too_many_requests', error_description: 'Muitos pedidos; tente mais tarde.' },
          true,
        );
        return true;
      }

      if (path === '/authorize') {
        if (method === 'GET') await authorize(res, url.searchParams);
        else if (method === 'POST') await authorize(res, new URLSearchParams(await readBody(req)));
        else json(res, 405, { error: 'invalid_request' });
        return true;
      }
      if (method === 'GET' && path === '/auth/github/start') {
        await startGitHub(res, url.searchParams.get('p') ?? '');
        return true;
      }
      if (method === 'GET' && path === '/auth/deny') {
        await deny(res, url.searchParams.get('p') ?? '');
        return true;
      }
      if (method === 'GET' && path === '/auth/callback/github') {
        await githubCallback(req, res, url.searchParams);
        return true;
      }
      if (method === 'GET' && path === '/conta/entrar') {
        await startBrowserLogin(res);
        return true;
      }
      if (method === 'POST' && path === '/conta/sair') {
        await logout(req, res);
        return true;
      }
      if (path === '/conta/entrar' || path === '/conta/sair') {
        json(res, 405, { error: 'invalid_request' });
        return true;
      }
      if (method !== 'POST') {
        json(res, 405, { error: 'invalid_request', error_description: 'Use POST.' }, true);
        return true;
      }
      const body = await readBody(req);
      if (path === '/token') await token(res, new URLSearchParams(body));
      else if (path === '/revoke') await revoke(res, new URLSearchParams(body));
      else await register(res, body);
      return true;
    },

    async authenticate(req) {
      const header = req.headers.authorization ?? '';
      const match = /^Bearer\s+(\S+)$/i.exec(header);
      if (!match?.[1]) return undefined;
      const record = await getJson<IssuedToken>(kv, `token#${sha256(match[1])}`);
      if (!record || record.kind !== 'access' || record.expiresAt <= now()) return undefined;
      const account = await getJson<Account>(kv, `account#${record.accountId}`);
      if (!account?.github) return undefined;
      return contextFor({ ...account, github: account.github });
    },

    async session(req) {
      const value = readCookie(req, sessionCookie);
      if (!value || !/^[A-Za-z0-9_-]{20,200}$/.test(value)) return undefined;
      const record = await getJson<BrowserSession>(kv, `session#${sha256(value)}`);
      if (!record || record.expiresAt <= now()) return undefined;
      const account = await getJson<Account>(kv, `account#${record.accountId}`);
      if (!account?.github) return undefined;
      return contextFor({ ...account, github: account.github });
    },

    challenge(req, res) {
      const hadToken = /^Bearer\s/i.test(req.headers.authorization ?? '');
      const params = [`resource_metadata="${prmUrl}"`, `scope="${SCOPE}"`];
      if (hadToken) params.push('error="invalid_token"');
      res.writeHead(401, {
        'content-type': 'application/json; charset=utf-8',
        'www-authenticate': `Bearer ${params.join(', ')}`,
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
        'access-control-expose-headers': 'www-authenticate',
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Entre com o GitHub para usar o StructCraft.' },
          id: null,
        }),
      );
    },

    viewLink(storeKey) {
      const payload = Buffer.from(JSON.stringify({ k: storeKey, e: now() + VIEW_TTL_MS }), 'utf8').toString(
        'base64url',
      );
      return `${issuer}/s/${payload}.${sign(options.signingKey, payload)}`;
    },

    openViewLink(value) {
      const [payload, signature] = value.split('.');
      if (!payload || !signature || !safeEqual(sign(options.signingKey, payload), signature))
        return undefined;
      try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
          k?: unknown;
          e?: unknown;
        };
        if (typeof data.k !== 'string' || typeof data.e !== 'number' || data.e <= now()) return undefined;
        return data.k;
      } catch {
        return undefined;
      }
    },
  };
}

/** Documento CIMD válido: client_id igual à própria URL, cliente público, redirects aceitáveis. */
export function parseClientDocument(url: string, text: string): ClientRecord | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = OAuthClientMetadataSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const id = (raw as { client_id?: unknown }).client_id;
  if (id !== url) return undefined;
  const meta = parsed.data;
  if (meta.token_endpoint_auth_method && meta.token_endpoint_auth_method !== 'none') return undefined;
  if (meta.redirect_uris.length === 0 || !meta.redirect_uris.every(acceptableRedirect)) return undefined;
  return {
    client_id: url,
    ...(meta.client_name ? { client_name: meta.client_name.slice(0, 80) } : {}),
    redirect_uris: meta.redirect_uris,
    kind: 'cimd',
  };
}

function withParams(base: string, params: Record<string, string | undefined>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) url.searchParams.set(key, value);
  return url.href;
}

/** Marca que a resposta foi enviada (permite `return html(...)` nas rotas). */
type Sent = true;

function html(res: ServerResponse, status: number, body: string): Sent {
  res.writeHead(status, PAGE_HEADERS);
  res.end(body);
  return true;
}

function json(res: ServerResponse, status: number, body: unknown, cors = status !== 405): Sent {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(cors ? { 'access-control-allow-origin': '*' } : {}),
  });
  res.end(JSON.stringify(body));
  return true;
}

function redirect(res: ServerResponse, location: string): Sent {
  res.writeHead(302, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  res.end();
  return true;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      data += chunk;
      if (data.length > 64 * 1024) req.destroy(new Error('Corpo grande demais'));
    });
    req.on('end', () => {
      ok(data);
    });
    req.on('error', fail);
  });
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

function clientIp(req: IncomingMessage): string {
  const fwd = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')[0]
    ?.trim();
  return fwd || req.socket.remoteAddress || 'desconhecido';
}

/** Limite simples por rota e IP, em janelas de 15 minutos. */
class Limiter {
  private readonly hits = new Map<string, { start: number; count: number }>();
  constructor(private readonly now: () => number) {}

  take(key: string, max: number): boolean {
    const at = this.now();
    const entry = this.hits.get(key);
    if (!entry || at - entry.start > 15 * 60_000) {
      this.hits.set(key, { start: at, count: 1 });
      if (this.hits.size > 10_000) this.hits.clear();
      return true;
    }
    entry.count++;
    return entry.count <= max;
  }
}
