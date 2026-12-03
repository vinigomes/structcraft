import { RemoteError } from '../../core/remote/github.js';

/**
 * Login e acesso ao código pelo GitHub App do StructCraft (permissões só de leitura:
 * Contents e Metadata). O token de usuário vale para a interseção entre o que a pessoa
 * acessa e os repositórios em que o app está instalado; expira em 8 horas e renova sozinho.
 */
export interface GitHubAppConfig {
  clientId: string;
  clientSecret: string;
  /** Nome curto do app, para o link de instalação (github.com/apps/<slug>/installations/new). */
  appSlug?: string;
}

/** Tokens de um site de código (GitHub, GitLab ou Bitbucket). */
export interface OAuthTokens {
  accessToken: string;
  /** Epoch ms; ausente quando o app não usa tokens que expiram. */
  accessExpiresAt?: number;
  refreshToken?: string;
  refreshExpiresAt?: number;
}

export type GitHubTokens = OAuthTokens;

/** Conta da pessoa no site: id estável (número no GitHub e no GitLab, uuid no Bitbucket) e nome de usuário. */
export interface GitUser {
  id: number | string;
  login: string;
}

export type GitHubUser = GitUser;

/** Um repositório que a pessoa alcança pelo StructCraft. */
export interface RepoListing {
  /** "dono/repo" no GitHub; "gitlab.com/grupo/projeto" e "bitbucket.org/ws/repo" (o que `parseRepo` aceita). */
  repo: string;
  private: boolean;
  defaultBranch: string;
}

export interface RepoList {
  repos: RepoListing[];
  /** Havia mais repositórios do que o limite pedido. */
  truncated: boolean;
}

/** Teto de repositórios lidos numa listagem (10 páginas de 100). */
export const MAX_REPO_LIST = 1000;

/** Login e leitura de repositórios num site de código (GitHub, GitLab ou Bitbucket), com OAuth. */
export interface GitOAuth {
  authorizeUrl(params: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(code: string, verifier: string, redirectUri: string): Promise<OAuthTokens>;
  refresh(refreshToken: string): Promise<OAuthTokens>;
  user(accessToken: string): Promise<GitUser>;
  /** A pessoa consegue ler esse repositório? */
  canRead(accessToken: string, owner: string, repo: string): Promise<boolean>;
  /** Repositórios que a pessoa lê pelo StructCraft, em ordem alfabética. */
  repos(accessToken: string, limit: number): Promise<RepoList>;
  /** Link para dar acesso a mais repositórios (GitHub: instalar o app), se houver. */
  installUrl?: string;
}

export type GitHubOAuth = GitOAuth;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

interface InstallationsPage {
  installations?: { id?: unknown }[];
}

interface ReposPage {
  repositories?: { full_name?: unknown; private?: unknown; default_branch?: unknown }[];
}

const PER_PAGE = 100;

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  error?: string;
}

export function createGitHubOAuth(
  config: GitHubAppConfig,
  fetchImpl: Fetch = fetch,
  now: () => number = Date.now,
): GitHubOAuth {
  const api = (path: string, token: string) =>
    fetchImpl(`https://api.github.com${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'structcraft',
      },
      signal: AbortSignal.timeout(10_000),
    });

  const tokenRequest = async (params: Record<string, string>): Promise<GitHubTokens> => {
    const res = await fetchImpl('https://github.com/login/oauth/access_token', {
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
    // o GitHub responde 200 com "error" no corpo quando o código ou o refresh não vale
    const body = (await res.json().catch(() => ({}))) as TokenResponse;
    if (!res.ok || body.error || !body.access_token) {
      throw new RemoteError('O GitHub recusou a autorização. Conecte o GitHub de novo.', 401);
    }
    const at = now();
    return {
      accessToken: body.access_token,
      ...(body.expires_in ? { accessExpiresAt: at + body.expires_in * 1000 } : {}),
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
      ...(body.refresh_token_expires_in
        ? { refreshExpiresAt: at + body.refresh_token_expires_in * 1000 }
        : {}),
    };
  };

  return {
    authorizeUrl({ state, codeChallenge, redirectUri }) {
      const qs = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return `https://github.com/login/oauth/authorize?${qs.toString()}`;
    },
    exchangeCode: (code, verifier, redirectUri) =>
      tokenRequest({ code, code_verifier: verifier, redirect_uri: redirectUri }),
    refresh: (refreshToken) => tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    async user(accessToken) {
      const res = await api('/user', accessToken);
      if (!res.ok) throw new RemoteError('Não consegui ler sua conta no GitHub.', 502);
      const body = (await res.json()) as Partial<GitHubUser>;
      if (typeof body.id !== 'number' || typeof body.login !== 'string')
        throw new RemoteError('Resposta inesperada do GitHub.', 502);
      return { id: body.id, login: body.login };
    },
    async canRead(accessToken, owner, repo) {
      const res = await api(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, accessToken);
      if (res.status === 404 || res.status === 403 || res.status === 401) return false;
      if (!res.ok) throw new RemoteError('O GitHub não respondeu; tente de novo em instantes.', 502);
      return true;
    },
    async repos(accessToken, limit) {
      const max = Math.max(1, Math.min(Math.floor(limit), MAX_REPO_LIST));
      const page = async <T>(path: string): Promise<T> => {
        const res = await api(path, accessToken);
        if (res.status === 401)
          throw new RemoteError('O GitHub recusou o acesso. Conecte o GitHub de novo.', 401);
        if (!res.ok) throw new RemoteError('O GitHub não respondeu; tente de novo em instantes.', 502);
        return (await res.json()) as T;
      };
      // instalações do app que a pessoa enxerga; cada uma tem seus repositórios
      const ids: number[] = [];
      for (let n = 1; ; n++) {
        const body = await page<InstallationsPage>(`/user/installations?per_page=${PER_PAGE}&page=${n}`);
        const items = body.installations ?? [];
        for (const item of items) if (typeof item.id === 'number') ids.push(item.id);
        if (items.length < PER_PAGE || n * PER_PAGE >= MAX_REPO_LIST) break;
      }
      const found = new Map<string, RepoListing>();
      let truncated = false;
      outer: for (const id of ids.sort((a, b) => a - b)) {
        for (let n = 1; ; n++) {
          const body = await page<ReposPage>(
            `/user/installations/${String(id)}/repositories?per_page=${PER_PAGE}&page=${n}`,
          );
          const items = body.repositories ?? [];
          for (const item of items) {
            if (typeof item.full_name !== 'string') continue;
            if (found.size >= max && !found.has(item.full_name)) {
              truncated = true;
              break outer;
            }
            found.set(item.full_name, {
              repo: item.full_name,
              private: item.private === true,
              defaultBranch: typeof item.default_branch === 'string' ? item.default_branch : 'main',
            });
          }
          if (items.length < PER_PAGE) break;
        }
      }
      const repos = [...found.values()].sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0));
      return { repos, truncated };
    },
    ...(config.appSlug
      ? { installUrl: `https://github.com/apps/${encodeURIComponent(config.appSlug)}/installations/new` }
      : {}),
  };
}
