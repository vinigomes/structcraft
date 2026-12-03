/**
 * Entrada da Lambda web: o `structcraft serve` de sempre (MCP, interface, páginas), atrás do
 * AWS Lambda Web Adapter. As análises rodam na Lambda de análise e o resultado fica no S3.
 */
import { startServe } from '../../cli/serve.js';
import { authFromEnv, type AuthServer } from '../../mcp/auth/index.js';
import {
  dynamoKeyValueStore,
  dynamoLockTable,
  kmsTokenCipher,
  lambdaInvoker,
  readSecureParameters,
  requiredEnv,
  s3BlobStore,
} from './aws.js';
import { createLambdaJob } from './lambda-job.js';
import { BlobResultStore } from './result-store.js';

const ttlMs = Number(process.env['STRUCTCRAFT_RESULT_TTL_MS'] ?? 30 * 60_000);
const store = new BlobResultStore(s3BlobStore(requiredEnv('STRUCTCRAFT_RESULTS_BUCKET')), {
  ttlMs,
  readOnly: true,
});
const job = createLambdaJob({
  store,
  locks: dynamoLockTable(requiredEnv('STRUCTCRAFT_LOCKS_TABLE')),
  invoke: lambdaInvoker(requiredEnv('STRUCTCRAFT_WORKER_FUNCTION')),
  cipher: kmsTokenCipher(requiredEnv('STRUCTCRAFT_KEY_ID')),
});

const publicUrl = process.env['STRUCTCRAFT_PUBLIC_URL'] ?? '';
const auth = await loginFromEnvironment();
const running = await startServe({
  port: Number(process.env['PORT'] ?? 8080),
  // O adaptador da Lambda fala com 127.0.0.1; fora dela (teste em contêiner) use 0.0.0.0.
  host: process.env['STRUCTCRAFT_HOST'] ?? '127.0.0.1',
  ...(publicUrl ? { publicUrl } : {}),
  job,
  store,
  ...(auth ? { auth } : {}),
});
console.log(
  `StructCraft online em ${running.url}${auth ? `, com login por ${auth.providers.join(', ')}` : ''}`,
);

/**
 * Login com GitHub: liga quando a stack informa o client id do GitHub App. Os segredos (do app,
 * da chave do serviço e, com GitLab ou Bitbucket, dos aplicativos deles) vêm do Parameter Store; as
 * contas ficam no DynamoDB. Se algo faltar, o serviço sobe anônimo, como antes, e registra o
 * motivo no log.
 */
async function loginFromEnvironment(): Promise<AuthServer | undefined> {
  if (!process.env['STRUCTCRAFT_GITHUB_CLIENT_ID']) return undefined;
  try {
    const prefix = requiredEnv('STRUCTCRAFT_SECRETS_PREFIX');
    const names = {
      secret: `${prefix}github-client-secret`,
      key: `${prefix}auth-key`,
      gitlab: `${prefix}gitlab-client-secret`,
      bitbucket: `${prefix}bitbucket-client-secret`,
    };
    const withGitLab = Boolean(process.env['STRUCTCRAFT_GITLAB_CLIENT_ID']);
    const withBitbucket = Boolean(process.env['STRUCTCRAFT_BITBUCKET_CLIENT_ID']);
    const secrets = await readSecureParameters([
      names.secret,
      names.key,
      ...(withGitLab ? [names.gitlab] : []),
      ...(withBitbucket ? [names.bitbucket] : []),
    ]);
    const kv = dynamoKeyValueStore(requiredEnv('STRUCTCRAFT_AUTH_TABLE'));
    return authFromEnv(
      {
        ...process.env,
        STRUCTCRAFT_GITHUB_CLIENT_SECRET: secrets[names.secret],
        STRUCTCRAFT_AUTH_KEY: secrets[names.key],
        ...(withGitLab ? { STRUCTCRAFT_GITLAB_CLIENT_SECRET: secrets[names.gitlab] } : {}),
        ...(withBitbucket ? { STRUCTCRAFT_BITBUCKET_CLIENT_SECRET: secrets[names.bitbucket] } : {}),
      },
      publicUrl.replace(/\/$/, ''),
      kv,
    );
  } catch (error) {
    console.error(`Login com GitHub desligado: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
