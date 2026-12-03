import { fetchClientDocument } from './cimd.js';
import { AesGcmSealer, deriveKeys } from './crypto.js';
import { createGitHubOAuth } from './github.js';
import { createBitbucketOAuth } from './bitbucket.js';
import { createGitLabOAuth } from './gitlab.js';
import { MemoryKeyValueStore, type KeyValueStore } from './kv.js';
import { createAuthServer, type AuthServer } from './server.js';

export {
  createAuthServer,
  PROVIDER_NAMES,
  type AccountContext,
  type AuthServer,
  type Provider,
} from './server.js';
export { MemoryKeyValueStore, type KeyValueStore } from './kv.js';
export {
  ACCOUNT_PAGE_HEADERS,
  accountErrorPage,
  accountLoginPage,
  accountPage,
  progressPage,
} from './pages.js';

/**
 * Liga o login com GitHub a partir de variáveis de ambiente. Sem `STRUCTCRAFT_GITHUB_CLIENT_ID`
 * o login fica desligado e o serviço segue anônimo, só com repositórios públicos.
 *
 * - STRUCTCRAFT_GITHUB_CLIENT_ID / STRUCTCRAFT_GITHUB_CLIENT_SECRET: do GitHub App.
 * - STRUCTCRAFT_GITHUB_APP_SLUG: nome curto do app, para o link de instalação.
 * - STRUCTCRAFT_GITLAB_CLIENT_ID / STRUCTCRAFT_GITLAB_CLIENT_SECRET: do aplicativo OAuth no
 *   gitlab.com (escopos read_user, read_api e read_repository; volta em <url>/auth/callback/gitlab).
 *   Opcionais: sem eles, só GitHub.
 * - STRUCTCRAFT_BITBUCKET_CLIENT_ID / STRUCTCRAFT_BITBUCKET_CLIENT_SECRET: key e secret do
 *   consumidor OAuth no Bitbucket Cloud (permissões Account: Read e Repositories: Read; callback
 *   <url>/auth/callback/bitbucket). Opcionais.
 * - STRUCTCRAFT_AUTH_KEY: chave do serviço em base64 (32 bytes ou mais), para cifrar e assinar.
 */
export function authFromEnv(
  env: Record<string, string | undefined>,
  issuer: string,
  kv: KeyValueStore = new MemoryKeyValueStore(),
): AuthServer | undefined {
  const clientId = env['STRUCTCRAFT_GITHUB_CLIENT_ID'];
  if (!clientId) return undefined;
  const clientSecret = env['STRUCTCRAFT_GITHUB_CLIENT_SECRET'];
  const key = env['STRUCTCRAFT_AUTH_KEY'];
  if (!clientSecret || !key)
    throw new Error('Login com GitHub precisa de STRUCTCRAFT_GITHUB_CLIENT_SECRET e STRUCTCRAFT_AUTH_KEY.');
  if (!issuer) throw new Error('Login com GitHub precisa da URL pública do serviço (--public-url).');
  const slug = env['STRUCTCRAFT_GITHUB_APP_SLUG'];
  const gitlabId = env['STRUCTCRAFT_GITLAB_CLIENT_ID'];
  const gitlabSecret = env['STRUCTCRAFT_GITLAB_CLIENT_SECRET'];
  if (gitlabId && !gitlabSecret)
    throw new Error('Login com GitLab precisa de STRUCTCRAFT_GITLAB_CLIENT_SECRET.');
  const bitbucketId = env['STRUCTCRAFT_BITBUCKET_CLIENT_ID'];
  const bitbucketSecret = env['STRUCTCRAFT_BITBUCKET_CLIENT_SECRET'];
  if (bitbucketId && !bitbucketSecret)
    throw new Error('Login com Bitbucket precisa de STRUCTCRAFT_BITBUCKET_CLIENT_SECRET.');
  const keys = deriveKeys(Buffer.from(key, 'base64'));
  return createAuthServer({
    issuer,
    kv,
    sealer: new AesGcmSealer(keys.sealing),
    signingKey: keys.signing,
    github: createGitHubOAuth({ clientId, clientSecret, ...(slug ? { appSlug: slug } : {}) }),
    ...(gitlabId && gitlabSecret
      ? {
          gitlab: createGitLabOAuth({
            clientId: gitlabId,
            clientSecret: gitlabSecret,
            redirectUri: `${issuer.replace(/\/$/, '')}/auth/callback/gitlab`,
          }),
        }
      : {}),
    ...(bitbucketId && bitbucketSecret
      ? { bitbucket: createBitbucketOAuth({ clientId: bitbucketId, clientSecret: bitbucketSecret }) }
      : {}),
    fetchClientDocument,
  });
}
