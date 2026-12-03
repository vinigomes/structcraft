import type { IncomingMessage, ServerResponse } from 'node:http';

import { OAuthClientMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js';

import {
  RemoteError,
  ACCOUNT_SCOPE_PREFIX,
  BITBUCKET_HOST,
  GITLAB_HOST,
  type RepoAccess,
  type RepoRef,
} from '../../core/remote/github.js';
import { isClientIdUrl, type DocumentFetcher } from './cimd.js';
import { randomToken, s256, safeEqual, sha256, sign, type Sealer } from './crypto.js';
import type { GitOAuth, GitUser, OAuthTokens, RepoList } from './github.js';
import { getJson, putJson, takeJson, type KeyValueStore } from './kv.js';
import { consentPage, errorPage, PAGE_HEADERS } from './pages.js';

/**
 * Servidor de autorização OAuth 2.1 do StructCraft para clientes MCP (Claude, ChatGPT, Claude
 * Code). O StructCraft emite os próprios tokens, com público `<emissor>/mcp`; por trás, guarda
 * cifrado o token do GitHub e do GitLab de cada conta, que nunca sai do servidor.
 *
 * Fluxo: /authorize valida cliente, redirect, PKCE e resource → página de consentimento →
 * GitHub, GitLab ou Bitbucket → /auth/callback/<site> → código de uso único para o cliente → /token.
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
/** Renova o token do site um pouco antes de vencer. */
const PROVIDER_REFRESH_MARGIN_MS = 5 * 60_000;

/** Sites de código em que a pessoa pode entrar. */
export type Provider = 'github' | 'gitlab' | 'bitbucket';

const PROVIDERS: readonly Provider[] = ['github', 'gitlab', 'bitbucket'];
const isProvider = (value: string): value is Provider => (PROVIDERS as readonly string[]).includes(value);

export const PROVIDER_NAMES: Record<Provider, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
};

/** Prefixo da chave que liga o usuário de um site a uma conta do StructCraft. */
const USER_KEY_PREFIX: Record<Provider, string> = { github: 'ghuser', gitlab: 'gluser', bitbucket: 'bbuser' };
const userKey = (provider: Provider, id: number | string) => `${USER_KEY_PREFIX[provider]}#${String(id)}`;

const providerOf = (ref: Pick<RepoRef, 'host'>): Provider =>
  ref.host === GITLAB_HOST ? 'gitlab' : ref.host === BITBUCKET_HOST ? 'bitbucket' : 'github';
const CIMD_CACHE_MS = 60 * 60_000;

export interface AuthServerOptions {
  /** URL pública do serviço, sem barra no fim (ex.: https://structcraft.dev). */
  issuer: string;
  kv: KeyValueStore;
  sealer: Sealer;
  /** Chave para assinar links da interface. */
  signingKey: Buffer;
  github: GitOAuth;
  /** Login com GitLab (gitlab.com). Sem ele, só GitHub. */
  gitlab?: GitOAuth;
  /** Login com Bitbucket Cloud (bitbucket.org). */
  bitbucket?: GitOAuth;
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

/** Login pela página da conta (sem cliente MCP): o PKCE do site e, se já havia sessão, a conta dela. */
interface BrowserLogin {
  verifier: string;
  provider?: Provider;
  /** Conta da sessão que pediu: o site novo é ligado a ela. */
  linkTo?: string;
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
  login?: { provider: Provider; state: string; verifier: string };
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

interface ProviderLink {
  /** Número no GitHub e no GitLab; uuid no Bitbucket. */
  userId: number | string;
  login: string;
  access: string;
  accessExpiresAt?: number;
  refresh?: string;
  refreshExpiresAt?: number;
}

export interface Account {
  id: string;
  createdAt: number;
  github?: ProviderLink;
  gitlab?: ProviderLink;
  bitbucket?: ProviderLink;
}

/** Quem está chamando o MCP, já autenticado. */
export interface AccountContext {
  accountId: string;
  /** Nome de usuário principal (GitHub, se ligado; senão GitLab). */
  login: string;
  /** Nome de usuário em cada site ligado à conta. */
  logins: Partial<Record<Provider, string>>;
  /** Sites que este servidor aceita e que a conta ainda não ligou. */
  connectable: Provider[];
  /** Acesso aos repositórios da pessoa, para o `RemoteAnalyzer`. */
  access: RepoAccess;
  /** Repositórios que a pessoa alcança pelo StructCraft, nos sites ligados. */
  listRepos(limit: number): Promise<AccountRepoList>;
  /** Link para instalar o app do StructCraft no GitHub em mais repositórios. */
  installUrl?: string;
}

/** Lista de repositórios da conta; um site que falhou não derruba a lista dos outros. */
export interface AccountRepoList extends RepoList {
  problems?: { provider: Provider; message: string }[];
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
  /** Sites em que dá para entrar neste servidor. */
  readonly providers: readonly Provider[];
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
  const callbackUrl = (provider: Provider) => `${issuer}/auth/callback/${provider}`;
  const now = options.now ?? Date.now;
  const { kv, sealer } = options;
  const clients: Partial<Record<Provider, GitOAuth>> = {
    github: options.github,
    ...(options.gitlab ? { gitlab: options.gitlab } : {}),
    ...(options.bitbucket ? { bitbucket: options.bitbucket } : {}),
  };
  const providers = PROVIDERS.filter((p) => clients[p]);
  /** Botões dos outros sites (além do GitHub), na ordem do plano. */
  const otherSites = (url: (p: Provider) => string) =>
    providers.filter((p) => p !== 'github').map((p) => ({ name: PROVIDER_NAMES[p], url: url(p) }));
  const oauth = (provider: Provider): GitOAuth => {
    const client = clients[provider];
    if (!client)
      throw new RemoteError(`O login com ${PROVIDER_NAMES[provider]} não está ligado neste servidor.`, 501);
    return client;
  };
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
        others: otherSites((p) => `${issuer}/auth/${p}/start?p=${pending.id}`),
        denyUrl: `${issuer}/auth/deny?p=${pending.id}`,
      }),
    );
  }

  const secureCookie = issuer.startsWith('https://');
  const cookieName = secureCookie ? '__Host-sc_login' : 'sc_login';

  const sessionCookie = secureCookie ? '__Host-sc_session' : 'sc_session';
  const cookie = (name: string, value: string, maxAgeS: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(maxAgeS)}${secureCookie ? '; Secure' : ''}`;

  /**
   * Entrar pela página da conta: vai direto ao site, sem cliente MCP no meio. Com sessão aberta,
   * o site escolhido é ligado à conta da sessão (ex.: quem entrou com GitHub conecta o GitLab).
   */
  async function startBrowserLogin(
    req: IncomingMessage,
    res: ServerResponse,
    provider: Provider,
  ): Promise<Sent> {
    const client = clients[provider];
    if (!client) return html(res, 404, errorPage(`O login com ${PROVIDER_NAMES[provider]} não está ligado.`));
    const state = randomToken(24);
    const verifier = randomToken(48);
    const current = await sessionRecord(req);
    const login: BrowserLogin = { verifier, provider, ...(current ? { linkTo: current.accountId } : {}) };
    await putJson(kv, `browserlogin#${state}`, login, now() + PENDING_TTL_MS);
    res.setHeader('set-cookie', cookie(cookieName, state, 900));
    return redirect(
      res,
      client.authorizeUrl({ state, codeChallenge: s256(verifier), redirectUri: callbackUrl(provider) }),
    );
  }

  async function sessionRecord(req: IncomingMessage): Promise<BrowserSession | undefined> {
    const value = readCookie(req, sessionCookie);
    if (!value || !/^[A-Za-z0-9_-]{20,200}$/.test(value)) return undefined;
    const record = await getJson<BrowserSession>(kv, `session#${sha256(value)}`);
    return record && record.expiresAt > now() ? record : undefined;
  }

  async function browserCallback(
    res: ServerResponse,
    params: URLSearchParams,
    provider: Provider,
    login: BrowserLogin,
  ): Promise<Sent> {
    const code = params.get('code');
    if (!code) return redirect(res, `${issuer}/conta`);
    const name = PROVIDER_NAMES[provider];
    let accountId: string;
    try {
      const client = oauth(provider);
      const tokens = await client.exchangeCode(code, login.verifier, callbackUrl(provider));
      const user = await client.user(tokens.accessToken);
      accountId = await linkAccount(provider, user, tokens, login.linkTo);
    } catch {
      return html(res, 502, errorPage(`Falha ao falar com o ${name}. Tente entrar de novo.`));
    }
    const value = randomToken();
    const expiresAt = now() + SESSION_TTL_MS;
    await putJson(
      kv,
      `session#${sha256(value)}`,
      { accountId, expiresAt } satisfies BrowserSession,
      expiresAt,
    );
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
   * A ligação usuário do site → conta é gravada primeiro e só se não existe: dois logins
   * simultâneos da mesma pessoa (em instâncias diferentes) caem na mesma conta. Quem já tem
   * sessão (`linkTo`) liga o site à conta dela, a menos que esse usuário já seja de outra conta.
   */
  async function linkAccount(
    provider: Provider,
    user: GitUser,
    tokens: OAuthTokens,
    linkTo?: string,
  ): Promise<string> {
    const candidate = linkTo ?? `a_${randomToken(16)}`;
    const existing = await kv.putIfAbsent(userKey(provider, user.id), candidate);
    const accountId = existing ?? candidate;
    const account: Account = (await getJson<Account>(kv, `account#${accountId}`)) ?? {
      id: accountId,
      createdAt: now(),
    };
    const previous = account[provider];
    // outra pessoa do mesmo site estava ligada a esta conta: a ligação antiga deixa de valer
    if (previous && previous.userId !== user.id) {
      const oldKey = userKey(provider, previous.userId);
      if ((await kv.get(oldKey)) === accountId) await kv.delete(oldKey);
    }
    account[provider] = await sealLink(provider, accountId, user, tokens);
    await putJson(kv, `account#${accountId}`, account);
    return accountId;
  }

  function linkedProviders(account: Account): Provider[] {
    return providers.filter((p) => account[p] !== undefined);
  }

  function contextFor(account: Account): AccountContext {
    const accountId = account.id;
    const linked = linkedProviders(account);
    const tokenFor = (ref: RepoRef) => providerToken(accountId, providerOf(ref));
    const access: RepoAccess = {
      scope: `${ACCOUNT_SCOPE_PREFIX}${accountId}`,
      token: tokenFor,
      canRead: async (ref: RepoRef) =>
        oauth(providerOf(ref)).canRead(await tokenFor(ref), ref.owner, ref.repo),
    };
    const logins: Partial<Record<Provider, string>> = {};
    for (const p of linked) logins[p] = account[p]?.login ?? '';
    return {
      accountId,
      login: account.github?.login ?? account.gitlab?.login ?? account.bitbucket?.login ?? '',
      logins,
      connectable: providers.filter((p) => !linked.includes(p)),
      access,
      listRepos: (limit: number) => listRepos(accountId, linked, limit),
      ...(account.github && options.github.installUrl ? { installUrl: options.github.installUrl } : {}),
    };
  }

  /** Junta as listas dos sites ligados; se um falhar, os outros ainda aparecem. */
  async function listRepos(accountId: string, linked: Provider[], limit: number): Promise<AccountRepoList> {
    const results = await Promise.allSettled(
      linked.map(async (p) => oauth(p).repos(await providerToken(accountId, p), limit)),
    );
    const repos: RepoList['repos'] = [];
    const problems: { provider: Provider; message: string }[] = [];
    let truncated = false;
    for (const [i, result] of results.entries()) {
      const provider = linked[i] as Provider;
      if (result.status === 'fulfilled') {
        repos.push(...result.value.repos);
        truncated ||= result.value.truncated;
      } else {
        const error: unknown = result.reason;
        problems.push({
          provider,
          message:
            error instanceof RemoteError
              ? error.message
              : `O ${PROVIDER_NAMES[provider]} não respondeu; tente de novo em instantes.`,
        });
      }
    }
    if (problems.length > 0 && problems.length === linked.length) {
      const first = results.find((r) => r.status === 'rejected');
      throw first?.reason instanceof Error
        ? first.reason
        : new RemoteError('Falha ao listar repositórios.', 502);
    }
    repos.sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0));
    const cut = repos.slice(0, limit);
    return {
      repos: cut,
      truncated: truncated || repos.length > cut.length,
      ...(problems.length > 0 ? { problems } : {}),
    };
  }

  async function startProvider(res: ServerResponse, provider: Provider, pendingId: string): Promise<Sent> {
    const client = clients[provider];
    const pending = await getJson<PendingAuthorization>(kv, `pending#${pendingId}`);
    if (!pending || !client)
      return html(res, 400, errorPage('O pedido de conexão expirou. Comece de novo pelo aplicativo.'));
    const login = { provider, state: randomToken(24), verifier: randomToken(48) };
    await putJson(kv, `pending#${pending.id}`, { ...pending, login }, now() + PENDING_TTL_MS);
    await kv.put(`oauthstate#${login.state}`, pending.id, now() + PENDING_TTL_MS);
    // amarra a volta do site ao navegador que começou o login
    res.setHeader('set-cookie', cookie(cookieName, login.state, 900));
    return redirect(
      res,
      client.authorizeUrl({
        state: login.state,
        codeChallenge: s256(login.verifier),
        redirectUri: callbackUrl(provider),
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

  async function providerCallback(
    req: IncomingMessage,
    res: ServerResponse,
    provider: Provider,
    params: URLSearchParams,
  ): Promise<Sent> {
    const state = params.get('state') ?? '';
    res.setHeader('set-cookie', cookie(cookieName, '', 0));
    if (!state || !safeEqual(readCookie(req, cookieName) ?? '', state))
      return html(res, 400, errorPage('Comece a conexão de novo pelo aplicativo, no mesmo navegador.'));
    const browserLogin = await takeJson<BrowserLogin>(kv, `browserlogin#${state}`);
    if (browserLogin) {
      if ((browserLogin.provider ?? 'github') !== provider)
        return html(res, 400, errorPage('Comece a conexão de novo pela página da conta.'));
      return browserCallback(res, params, provider, browserLogin);
    }
    const pendingId = await kv.take(`oauthstate#${state}`);
    const pending = pendingId ? await takeJson<PendingAuthorization>(kv, `pending#${pendingId}`) : undefined;
    if (!pending?.login || pending.login.provider !== provider || !safeEqual(pending.login.state, state))
      return html(res, 400, errorPage('O pedido de conexão expirou. Comece de novo pelo aplicativo.'));
    const back = (extra: Record<string, string | undefined>) =>
      redirect(res, withParams(pending.redirectUri, { ...extra, state: pending.state, iss: issuer }));

    const name = PROVIDER_NAMES[provider];
    const code = params.get('code');
    if (!code) return back({ error: 'access_denied', error_description: `O ${name} não autorizou.` });
    let tokens: OAuthTokens;
    let user: GitUser;
    try {
      const client = oauth(provider);
      tokens = await client.exchangeCode(code, pending.login.verifier, callbackUrl(provider));
      user = await client.user(tokens.accessToken);
    } catch {
      return back({ error: 'server_error', error_description: `Falha ao falar com o ${name}.` });
    }

    const accountId = await linkAccount(provider, user, tokens);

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
    provider: Provider,
    accountId: string,
    user: GitUser,
    tokens: OAuthTokens,
  ): Promise<ProviderLink> {
    return {
      userId: user.id,
      login: user.login,
      access: await sealer.seal(tokens.accessToken, `${provider}-access:${accountId}`),
      ...(tokens.accessExpiresAt !== undefined ? { accessExpiresAt: tokens.accessExpiresAt } : {}),
      ...(tokens.refreshToken
        ? { refresh: await sealer.seal(tokens.refreshToken, `${provider}-refresh:${accountId}`) }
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

  // ---- token da conta em cada site ----

  async function providerToken(accountId: string, provider: Provider): Promise<string> {
    const name = PROVIDER_NAMES[provider];
    const client = oauth(provider);
    const account = await getJson<Account>(kv, `account#${accountId}`);
    const link = account?.[provider];
    if (!account || !link)
      throw new RemoteError(
        `Conecte o ${name} na sua conta do StructCraft (${issuer}/conta) para analisar repositórios de lá.`,
        401,
      );
    const fresh =
      link.accessExpiresAt === undefined || link.accessExpiresAt - PROVIDER_REFRESH_MARGIN_MS > now();
    if (fresh) return sealer.open(link.access, `${provider}-access:${accountId}`);
    if (!link.refresh || (link.refreshExpiresAt !== undefined && link.refreshExpiresAt <= now()))
      throw new RemoteError(`A conexão com o ${name} venceu. Conecte de novo.`, 401);
    let refreshed: OAuthTokens;
    try {
      refreshed = await client.refresh(await sealer.open(link.refresh, `${provider}-refresh:${accountId}`));
    } catch (error) {
      // O refresh token pode ser de uso único (GitHub e GitLab): se outra instância renovou no mesmo
      // instante, a conta já tem o token novo.
      const latest = (await getJson<Account>(kv, `account#${accountId}`))?.[provider];
      if (
        latest?.accessExpiresAt !== undefined &&
        latest.accessExpiresAt - PROVIDER_REFRESH_MARGIN_MS > now()
      )
        return sealer.open(latest.access, `${provider}-access:${accountId}`);
      throw error;
    }
    account[provider] = await sealLink(
      provider,
      accountId,
      { id: link.userId, login: link.login },
      refreshed,
    );
    await putJson(kv, `account#${accountId}`, account);
    return refreshed.accessToken;
  }

  return {
    mcpUrl,
    providers,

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
        '/auth/gitlab/start',
        '/auth/bitbucket/start',
        '/auth/deny',
        '/auth/callback/github',
        '/auth/callback/gitlab',
        '/auth/callback/bitbucket',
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
      const start = /^\/auth\/(github|gitlab|bitbucket)\/start$/.exec(path);
      if (method === 'GET' && start?.[1]) {
        await startProvider(res, start[1] as Provider, url.searchParams.get('p') ?? '');
        return true;
      }
      if (method === 'GET' && path === '/auth/deny') {
        await deny(res, url.searchParams.get('p') ?? '');
        return true;
      }
      const back = /^\/auth\/callback\/(github|gitlab|bitbucket)$/.exec(path);
      if (method === 'GET' && back?.[1]) {
        await providerCallback(req, res, back[1] as Provider, url.searchParams);
        return true;
      }
      if (method === 'GET' && path === '/conta/entrar') {
        const choice = url.searchParams.get('com') ?? 'github';
        if (!isProvider(choice)) return html(res, 404, errorPage('Site desconhecido.'));
        await startBrowserLogin(req, res, choice);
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
      if (!account || linkedProviders(account).length === 0) return undefined;
      return contextFor(account);
    },

    async session(req) {
      const record = await sessionRecord(req);
      if (!record) return undefined;
      const account = await getJson<Account>(kv, `account#${record.accountId}`);
      if (!account || linkedProviders(account).length === 0) return undefined;
      return contextFor(account);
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
          error: {
            code: -32001,
            message: `Entre com o ${providers.map((p) => PROVIDER_NAMES[p]).join(' ou o ')} para usar o StructCraft.`,
          },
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
