import { GITLAB_HOST, RemoteError } from '../../core/remote/github.js';
import { MAX_REPO_LIST, type GitOAuth, type OAuthTokens, type RepoListing } from './github.js';

/**
 * Login e acesso ao código pelo aplicativo OAuth do StructCraft no gitlab.com (sem instâncias
 * próprias, por enquanto). Escopos só de leitura: read_user, read_api e read_repository. O token
 * vale 2 horas e renova sozinho; o refresh token muda a cada renovação.
 */
export interface GitLabAppConfig {
  clientId: string;
  clientSecret: string;
  /** Endereço de volta registrado no aplicativo (o GitLab pede o mesmo na renovação). */
  redirectUri: string;
}

export const GITLAB_SCOPES = 'read_user read_api read_repository';

const BASE = `https://${GITLAB_HOST}`;
const PER_PAGE = 100;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
}

interface ProjectItem {
  path_with_namespace?: unknown;
  visibility?: unknown;
  default_branch?: unknown;
}

export function createGitLabOAuth(
  config: GitLabAppConfig,
  fetchImpl: Fetch = fetch,
  now: () => number = Date.now,
): GitOAuth {
  const api = (path: string, token: string) =>
    fetchImpl(`${BASE}/api/v4${path}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'structcraft' },
      signal: AbortSignal.timeout(10_000),
    });

  const tokenRequest = async (params: Record<string, string>): Promise<OAuthTokens> => {
    const res = await fetchImpl(`${BASE}/oauth/token`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': 'structcraft',
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...params,
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as TokenResponse;
    if (!res.ok || body.error || !body.access_token)
      throw new RemoteError('O GitLab recusou a autorização. Conecte o GitLab de novo.', 401);
    return {
      accessToken: body.access_token,
      ...(body.expires_in ? { accessExpiresAt: now() + body.expires_in * 1000 } : {}),
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
    };
  };

  return {
    authorizeUrl({ state, codeChallenge, redirectUri }) {
      const qs = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        state,
        scope: GITLAB_SCOPES,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return `${BASE}/oauth/authorize?${qs.toString()}`;
    },
    exchangeCode: (code, verifier, redirectUri) =>
      tokenRequest({
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    refresh: (refreshToken) =>
      tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        redirect_uri: config.redirectUri,
      }),
    async user(accessToken) {
      const res = await api('/user', accessToken);
      if (!res.ok) throw new RemoteError('Não consegui ler sua conta no GitLab.', 502);
      const body = (await res.json()) as { id?: unknown; username?: unknown };
      if (typeof body.id !== 'number' || typeof body.username !== 'string')
        throw new RemoteError('Resposta inesperada do GitLab.', 502);
      return { id: body.id, login: body.username };
    },
    async canRead(accessToken, owner, repo) {
      const res = await api(`/projects/${encodeURIComponent(`${owner}/${repo}`)}`, accessToken);
      if (res.status === 404 || res.status === 403 || res.status === 401) return false;
      if (!res.ok) throw new RemoteError('O GitLab não respondeu; tente de novo em instantes.', 502);
      return true;
    },
    async repos(accessToken, limit) {
      const max = Math.max(1, Math.min(Math.floor(limit), MAX_REPO_LIST));
      const found = new Map<string, RepoListing>();
      let truncated = false;
      // projetos em que a pessoa é membro (direto ou por grupo), em ordem estável de id
      outer: for (let n = 1; ; n++) {
        const res = await api(
          `/projects?membership=true&simple=true&archived=false&order_by=id&sort=asc&per_page=${String(PER_PAGE)}&page=${String(n)}`,
          accessToken,
        );
        if (res.status === 401)
          throw new RemoteError('O GitLab recusou o acesso. Conecte o GitLab de novo.', 401);
        if (!res.ok) throw new RemoteError('O GitLab não respondeu; tente de novo em instantes.', 502);
        const items = (await res.json()) as ProjectItem[];
        for (const item of Array.isArray(items) ? items : []) {
          if (typeof item.path_with_namespace !== 'string') continue;
          const repo = `${GITLAB_HOST}/${item.path_with_namespace}`;
          if (found.size >= max && !found.has(repo)) {
            truncated = true;
            break outer;
          }
          found.set(repo, {
            repo,
            private: item.visibility !== 'public',
            defaultBranch: typeof item.default_branch === 'string' ? item.default_branch : 'main',
          });
        }
        if (!Array.isArray(items) || items.length < PER_PAGE) break;
        if (n * PER_PAGE >= MAX_REPO_LIST) {
          truncated = true;
          break;
        }
      }
      const repos = [...found.values()].sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0));
      return { repos, truncated };
    },
  };
}
