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

export interface GitHubTokens {
  accessToken: string;
  /** Epoch ms; ausente quando o app não usa tokens que expiram. */
  accessExpiresAt?: number;
  refreshToken?: string;
  refreshExpiresAt?: number;
}

export interface GitHubUser {
  id: number;
  login: string;
}

export interface GitHubOAuth {
  authorizeUrl(params: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(code: string, verifier: string, redirectUri: string): Promise<GitHubTokens>;
  refresh(refreshToken: string): Promise<GitHubTokens>;
  user(accessToken: string): Promise<GitHubUser>;
  /** A pessoa (com o app) consegue ler esse repositório? */
  canRead(accessToken: string, owner: string, repo: string): Promise<boolean>;
  /** Link para instalar o app em mais repositórios, se o nome curto do app for conhecido. */
  installUrl?: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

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
    ...(config.appSlug
      ? { installUrl: `https://github.com/apps/${encodeURIComponent(config.appSlug)}/installations/new` }
      : {}),
  };
}
