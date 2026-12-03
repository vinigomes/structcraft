import { BITBUCKET_HOST, RemoteError } from '../../core/remote/github.js';
import { MAX_REPO_LIST, type GitOAuth, type OAuthTokens, type RepoListing } from './github.js';

/**
 * Login e acesso ao código pelo consumidor OAuth do StructCraft no Bitbucket Cloud (bitbucket.org).
 * As permissões ficam no próprio consumidor (só leitura: Account e Repositories) e o endereço de
 * volta também: precisa ser `<url>/auth/callback/bitbucket`. O token vale 2 horas e renova sozinho.
 */
export interface BitbucketAppConfig {
  /** Key do consumidor. */
  clientId: string;
  /** Secret do consumidor. */
  clientSecret: string;
}

/** Permissões que o consumidor precisa ter marcadas no Bitbucket. */
export const BITBUCKET_SCOPES = 'account repository';

const SITE = `https://${BITBUCKET_HOST}`;
const API = 'https://api.bitbucket.org/2.0';
const PAGE_LEN = 100;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
}

interface Page<T> {
  values?: T[];
  next?: unknown;
}

interface WorkspaceAccess {
  workspace?: { slug?: unknown };
  slug?: unknown;
}

interface RepositoryItem {
  full_name?: unknown;
  slug?: unknown;
  is_private?: unknown;
  mainbranch?: { name?: unknown } | null;
  workspace?: { slug?: unknown };
}

const byRepo = (a: RepoListing, b: RepoListing) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0);

export function createBitbucketOAuth(
  config: BitbucketAppConfig,
  fetchImpl: Fetch = fetch,
  now: () => number = Date.now,
): GitOAuth {
  const get = (url: string, token: string) =>
    fetchImpl(url, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'structcraft' },
      signal: AbortSignal.timeout(10_000),
    });

  const tokenRequest = async (params: Record<string, string>): Promise<OAuthTokens> => {
    const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`, 'utf8').toString('base64');
    const res = await fetchImpl(`${SITE}/site/oauth2/access_token`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': 'structcraft',
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as TokenResponse;
    if (!res.ok || body.error || !body.access_token)
      throw new RemoteError('O Bitbucket recusou a autorização. Conecte o Bitbucket de novo.', 401);
    return {
      accessToken: body.access_token,
      ...(body.expires_in ? { accessExpiresAt: now() + body.expires_in * 1000 } : {}),
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
    };
  };

  /** Uma página da API; só segue o "next" que aponta para a própria API do Bitbucket. */
  const page = async <T>(url: string, token: string): Promise<Page<T>> => {
    const res = await get(url, token);
    if (res.status === 401)
      throw new RemoteError('O Bitbucket recusou o acesso. Conecte o Bitbucket de novo.', 401);
    if (!res.ok) throw new RemoteError('O Bitbucket não respondeu; tente de novo em instantes.', 502);
    return (await res.json()) as Page<T>;
  };
  const nextUrl = (body: Page<unknown>): string | undefined =>
    typeof body.next === 'string' && body.next.startsWith(`${API}/`) ? body.next : undefined;

  return {
    // o endereço de volta é o do consumidor no Bitbucket; o PKCE vai junto para quem o aceita
    authorizeUrl({ state, codeChallenge }) {
      const qs = new URLSearchParams({
        client_id: config.clientId,
        response_type: 'code',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return `${SITE}/site/oauth2/authorize?${qs.toString()}`;
    },
    exchangeCode: (code, verifier) =>
      tokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier }),
    refresh: (refreshToken) => tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    async user(accessToken) {
      const res = await get(`${API}/user`, accessToken);
      if (!res.ok) throw new RemoteError('Não consegui ler sua conta no Bitbucket.', 502);
      const body = (await res.json()) as { uuid?: unknown; username?: unknown; nickname?: unknown };
      const login = typeof body.username === 'string' && body.username ? body.username : body.nickname;
      if (typeof body.uuid !== 'string' || !body.uuid || typeof login !== 'string' || !login)
        throw new RemoteError('Resposta inesperada do Bitbucket.', 502);
      return { id: body.uuid, login };
    },
    async canRead(accessToken, owner, repo) {
      const res = await get(
        `${API}/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        accessToken,
      );
      if (res.status === 404 || res.status === 403 || res.status === 401) return false;
      if (!res.ok) throw new RemoteError('O Bitbucket não respondeu; tente de novo em instantes.', 502);
      return true;
    },
    async repos(accessToken, limit) {
      const max = Math.max(1, Math.min(Math.floor(limit), MAX_REPO_LIST));
      const maxPages = MAX_REPO_LIST / PAGE_LEN;
      let pages = 0;
      // workspaces em que a pessoa é membro; o Bitbucket não lista mais os repositórios de todos de uma vez
      const workspaces = new Set<string>();
      for (let url: string | undefined = `${API}/user/workspaces?pagelen=${String(PAGE_LEN)}`; url;) {
        const body: Page<WorkspaceAccess> = await page<WorkspaceAccess>(url, accessToken);
        for (const item of body.values ?? []) {
          const slug = item.workspace?.slug ?? item.slug;
          if (typeof slug === 'string' && slug) workspaces.add(slug);
        }
        url = ++pages < maxPages ? nextUrl(body) : undefined;
      }
      const found = new Map<string, RepoListing>();
      let truncated = false;
      outer: for (const workspace of [...workspaces].sort()) {
        let url: string | undefined =
          `${API}/repositories/${encodeURIComponent(workspace)}?role=member&pagelen=${String(PAGE_LEN)}`;
        while (url) {
          if (pages++ >= maxPages * 2) {
            truncated = true;
            break outer;
          }
          const body: Page<RepositoryItem> = await page<RepositoryItem>(url, accessToken);
          for (const item of body.values ?? []) {
            const ws = typeof item.workspace?.slug === 'string' ? item.workspace.slug : workspace;
            const name =
              typeof item.slug === 'string'
                ? `${ws}/${item.slug}`
                : typeof item.full_name === 'string'
                  ? item.full_name
                  : undefined;
            if (!name) continue;
            const repo = `${BITBUCKET_HOST}/${name}`;
            if (found.size >= max && !found.has(repo)) {
              truncated = true;
              break outer;
            }
            const branch = item.mainbranch?.name;
            found.set(repo, {
              repo,
              private: item.is_private !== false,
              defaultBranch: typeof branch === 'string' ? branch : 'main',
            });
          }
          url = nextUrl(body);
        }
      }
      return { repos: [...found.values()].sort(byRepo), truncated };
    },
  };
}
