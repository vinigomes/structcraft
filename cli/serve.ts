import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Buffer } from 'node:buffer';

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Command, Option } from 'commander';

import { createRegistry, type CommandRegistry } from '../core/commands/index.js';
import {
  BITBUCKET_HOST,
  GITLAB_HOST,
  parseRepo,
  RemoteAnalyzer,
  RemoteError,
  repoName,
  viewPath,
  withBranch,
  type AnalysisJob,
  type RemoteLimits,
  type RepoRef,
  type ResultStore,
  storeKeyOf,
} from '../core/remote/github.js';
import { buildPayload, renderAppHtml } from '../core/report/html.js';
import { redactUrl } from '../core/security/redact.js';
import { iconFile, type IconFile } from '../core/site/icons.js';
import { renderLanding, renderLoading } from '../core/site/landing.js';
import { renderPrivacy } from '../core/site/privacy.js';
import { TOOL_VERSION } from '../core/version.js';
import {
  ACCOUNT_PAGE_HEADERS,
  accountErrorPage,
  accountLoginPage,
  accountPage,
  authFromEnv,
  PROVIDER_NAMES as SITE_NAMES,
  progressPage,
  type AccountContext,
  type AuthServer,
} from '../mcp/auth/index.js';
import { MAX_REPO_LIST } from '../mcp/auth/github.js';
import { createRemoteMcpServer } from '../mcp/remote.js';
import type { CliIO } from './program.js';

export const REPO_URL = 'https://github.com/vinigomes/structcraft';
/** Repositórios mostrados na página da conta (o filtro procura em até MAX_REPO_LIST). */
const DEFAULT_ACCOUNT_LIST = 200;
const PAGE_WAIT_MS = 8_000;

export interface ServeOptions {
  port: number;
  host: string;
  /** URL pública (ex.: https://structcraft.onrender.com). Vazio = deduzida do pedido. */
  publicUrl?: string;
  demoUrl?: string;
  limits?: RemoteLimits;
  /** Só para testes: troca a origem dos clones. */
  cloneUrl?: (ref: RepoRef) => string;
  /** Só para testes: troca o job de análise. */
  job?: AnalysisJob;
  /** Onde os resultados ficam guardados (ex.: S3 na AWS). Padrão: memória do processo. */
  store?: ResultStore;
  /** Quanto as tools do MCP esperam a análise antes de responder "em andamento". */
  toolWaitMs?: number;
  /** Quanto a página da conta espera a análise antes de mostrar "analisando". */
  pageWaitMs?: number;
  /** Análises novas (sem cache) por IP por hora. */
  perIpPerHour?: number;
  /**
   * Login com GitHub (servidor de autorização OAuth do MCP). Ligado, /mcp exige login e aceita
   * repositórios privados; desligado, o serviço segue anônimo, só com repositórios públicos.
   */
  auth?: AuthServer;
}

export interface RunningServer {
  server: Server;
  url: string;
  analyzer: RemoteAnalyzer;
  close(): Promise<void>;
}

/**
 * Modo online: analisa repositórios PÚBLICOS do GitHub e expõe o MCP via Streamable HTTP em /mcp.
 * Nunca lê caminhos locais informados pelo usuário; tudo passa por parseRepo().
 */
export async function startServe(options: ServeOptions): Promise<RunningServer> {
  const registry: CommandRegistry = createRegistry();
  const analyzer = new RemoteAnalyzer({
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.cloneUrl ? { cloneUrl: options.cloneUrl, allowLocalClone: true } : {}),
    ...(options.job ? { job: options.job } : {}),
    ...(options.store ? { store: options.store } : {}),
  });
  const limiter = new RateLimiter(options.perIpPerHour ?? 20, 60 * 60_000);

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (!res.headersSent)
        sendJson(res, 500, { error: redactUrl(error instanceof Error ? error.message : String(error)) });
    });
  });

  const publicUrl = (req: IncomingMessage) => {
    if (options.publicUrl) return options.publicUrl.replace(/\/$/, '');
    const proto =
      String(req.headers['x-forwarded-proto'] ?? 'http')
        .split(',')[0]
        ?.trim() ?? 'http';
    return `${proto}://${req.headers.host ?? 'localhost'}`;
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<Sent | undefined> {
    const url = new URL(req.url ?? '/', 'http://local');
    const path = url.pathname;

    if (path === '/health') return send(res, 200, 'text/plain; charset=utf-8', 'ok');

    const icon = req.method === 'GET' || req.method === 'HEAD' ? iconFile(path) : undefined;
    if (icon) return sendIcon(res, req.method === 'HEAD', icon);

    if (options.auth && (await options.auth.handle(req, res))) return;

    if (path === '/mcp') {
      let account: AccountContext | undefined;
      if (options.auth) {
        account = await options.auth.authenticate(req);
        if (!account) {
          options.auth.challenge(req, res);
          return;
        }
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Use POST (MCP Streamable HTTP, sem sessão)' },
          id: null,
        });
      }
      const body = JSON.parse(await readBody(req)) as unknown;
      const mcp = createRemoteMcpServer({
        registry,
        analyzer,
        publicUrl: publicUrl(req),
        ...(options.toolWaitMs !== undefined ? { waitMs: options.toolWaitMs } : {}),
        ...(account && options.auth ? { account, viewLink: options.auth.viewLink.bind(options.auth) } : {}),
      });
      // sem sessionIdGenerator = modo sem sessão (um servidor por pedido)
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      res.on('close', () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Método não permitido' });

    if (path === '/' || path === '/index.html') {
      return send(
        res,
        200,
        'text/html; charset=utf-8',
        renderLanding({
          serviceUrl: publicUrl(req),
          version: TOOL_VERSION,
          repoUrl: REPO_URL,
          ...(options.demoUrl ? { demoUrl: options.demoUrl } : {}),
          ...(options.auth
            ? {
                accountUrl: '/conta',
                loginSites: options.auth.providers.map((provider) => SITE_NAMES[provider]),
              }
            : {}),
        }),
      );
    }

    if (path === '/privacy') {
      return send(res, 200, 'text/html; charset=utf-8', renderPrivacy({ repoUrl: REPO_URL }));
    }

    if (path === '/go') {
      try {
        const ref = parseRepo(url.searchParams.get('repo') ?? '');
        return redirect(res, viewPath(ref));
      } catch {
        return redirect(res, '/');
      }
    }

    // página da conta: entrar com o GitHub, ver os repositórios e abrir a análise de cada um
    if (options.auth && (path === '/conta' || path === '/conta/abrir')) {
      const account = await options.auth.session(req);
      if (!account) {
        if (path === '/conta/abrir') return redirect(res, '/conta');
        return sendPage(
          res,
          200,
          accountLoginPage(
            '/conta/entrar',
            options.auth.providers
              .filter((p) => p !== 'github')
              .map((p) => ({ name: SITE_NAMES[p], url: `/conta/entrar?com=${p}` })),
          ),
        );
      }
      if (path === '/conta') {
        const filter = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
        let list;
        try {
          list = await account.listRepos(filter ? MAX_REPO_LIST : DEFAULT_ACCOUNT_LIST);
        } catch (error) {
          const status = error instanceof RemoteError ? error.status : 500;
          return sendPage(res, status, accountErrorPage(redactUrl((error as Error).message), '/conta'));
        }
        const needle = filter.toLowerCase();
        const repos = needle ? list.repos.filter((r) => r.repo.toLowerCase().includes(needle)) : list.repos;
        return sendPage(
          res,
          200,
          accountPage({
            sites: options.auth.providers.map((provider) => {
              const login = account.logins[provider];
              const problem = list.problems?.find((p) => p.provider === provider)?.message;
              return {
                name: SITE_NAMES[provider],
                ...(login !== undefined ? { login } : {}),
                connectUrl: `/conta/entrar?com=${provider}`,
                ...(problem ? { problem: redactUrl(problem) } : {}),
              };
            }),
            repos: repos.slice(0, DEFAULT_ACCOUNT_LIST),
            filter,
            truncated: list.truncated || repos.length > DEFAULT_ACCOUNT_LIST,
            openUrl: (repo) => `/conta/abrir?${new URLSearchParams({ repo }).toString()}`,
            ...(account.installUrl ? { installUrl: account.installUrl } : {}),
            logoutUrl: '/conta/sair',
          }),
        );
      }
      let ref: RepoRef;
      try {
        ref = parseRepo(url.searchParams.get('repo') ?? '');
      } catch {
        return redirect(res, '/conta');
      }
      try {
        const result = await analyzer.analyzeWithin(ref, options.pageWaitMs ?? PAGE_WAIT_MS, account.access);
        if (result.status === 'pending') return sendPage(res, 202, progressPage(repoName(ref), '/conta'));
        return redirect(res, options.auth.viewLink(storeKeyOf(result.analysis)));
      } catch (error) {
        const status = error instanceof RemoteError ? error.status : 500;
        return sendPage(res, status, accountErrorPage(redactUrl((error as Error).message), '/conta'));
      }
    }

    if (path === '/api/analyze') {
      if (req.headers['x-structcraft'] !== '1')
        return sendJson(res, 403, { error: 'Cabeçalho x-structcraft ausente' });
      let ref: RepoRef;
      try {
        ref = withRef(parseRepo(url.searchParams.get('repo') ?? ''), url.searchParams.get('ref'));
      } catch (error) {
        return sendJson(res, 400, { error: (error as Error).message });
      }
      if (!(await analyzer.cached(ref)) && !analyzer.running(ref) && !limiter.take(clientIp(req))) {
        return sendJson(res, 429, {
          error:
            'Limite de análises por hora atingido. Tente mais tarde ou rode localmente com "npx structcraft ui .".',
        });
      }
      try {
        const a = await analyzer.analyze(ref);
        return sendJson(res, 200, {
          repo: a.key,
          commit: a.sha,
          files: a.files,
          edges: a.model.edges.length,
        });
      } catch (error) {
        const status = error instanceof RemoteError ? error.status : 500;
        return sendJson(res, status, { error: redactUrl((error as Error).message) });
      }
    }

    // link assinado (pessoal, 15 minutos) para um resultado de conta
    const signed = /^\/s\/([A-Za-z0-9_.-]+)$/.exec(path);
    if (signed?.[1]) {
      const key = options.auth?.openViewLink(signed[1]);
      const hit = key ? await analyzer.byStoreKey(key) : undefined;
      if (!hit)
        return send(
          res,
          404,
          'text/plain; charset=utf-8',
          'Link vencido ou inválido. Peça um link novo pelo assistente.',
        );
      const payload = buildPayload({ ...hit.model, workspace: hit.key }, hit.config, 'report');
      return send(res, 200, 'text/html; charset=utf-8', renderAppHtml(payload));
    }

    // /r/dono/repo (GitHub), /r/gitlab.com/grupo[/sub]/projeto (GitLab) ou /r/bitbucket.org/ws/repo
    const view = /^\/r\/((?:[^/]+\/)+[^/]+)\/?$/.exec(path);
    if (view?.[1]) {
      let ref: RepoRef;
      try {
        ref = withRef(parseViewPath(view[1]), url.searchParams.get('ref'));
      } catch {
        return redirect(res, '/');
      }
      const hit = await analyzer.cached(ref);
      if (hit) {
        const payload = buildPayload({ ...hit.model, workspace: hit.key }, hit.config, 'report');
        return send(res, 200, 'text/html; charset=utf-8', renderAppHtml(payload));
      }
      const qs = new URLSearchParams({
        repo: repoName(ref),
        ...(ref.ref ? { ref: ref.ref } : {}),
      });
      return send(
        res,
        200,
        'text/html; charset=utf-8',
        renderLoading(repoName(ref), viewPath(ref), `/api/analyze?${qs.toString()}`),
      );
    }

    return sendJson(res, 404, { error: 'Não encontrado' });
  }

  await new Promise<void>((ok) => server.listen(options.port, options.host, ok));
  const address = server.address() as AddressInfo;
  return {
    server,
    analyzer,
    url: `http://${options.host === '0.0.0.0' ? '127.0.0.1' : options.host}:${address.port}/`,
    close: () =>
      new Promise<void>((ok) => {
        analyzer.dispose();
        server.close(() => {
          ok();
        });
      }),
  };
}

function withRef(ref: RepoRef, extra: string | null): RepoRef {
  return extra ? withBranch(ref, extra) : ref;
}

/** "dono/repo", "gitlab.com/grupo/projeto" ou "bitbucket.org/ws/repo", vindo do caminho /r/... */
function parseViewPath(raw: string): RepoRef {
  const parts = raw.split('/').map((part) => decodeURIComponent(part));
  const site = parts[0]?.toLowerCase();
  if (site === GITLAB_HOST) return parseRepo(`https://${parts.join('/')}`);
  if (site === BITBUCKET_HOST) {
    if (parts.length !== 3) throw new RemoteError('Repositório inválido.', 400);
    return parseRepo(`https://${parts.join('/')}`);
  }
  if (parts.length !== 2) throw new RemoteError('Repositório inválido.', 400);
  return parseRepo(parts.join('/'));
}

function clientIp(req: IncomingMessage): string {
  const fwd = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')[0]
    ?.trim();
  return fwd || req.socket.remoteAddress || 'desconhecido';
}

/** Janela deslizante simples por IP, em memória. */
class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  take(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.hits.clear();
    return true;
  }
}

/** Marca que a resposta foi enviada (permite `return send(...)` nos handlers). */
type Sent = true;

function send(res: ServerResponse, status: number, type: string, body: string): Sent {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
  return true;
}

/** Ícone do site: muda pouco, então pode ficar um dia no cache do navegador. */
function sendIcon(res: ServerResponse, headOnly: boolean, icon: IconFile): Sent {
  const body = Buffer.from(icon.body, icon.encoding);
  res.writeHead(200, {
    'content-type': icon.type,
    'content-length': String(body.length),
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  });
  res.end(headOnly ? undefined : body);
  return true;
}

/** Páginas da conta: sem script, sem iframe, formulários só para o próprio site. */
function sendPage(res: ServerResponse, status: number, html: string): Sent {
  res.writeHead(status, ACCOUNT_PAGE_HEADERS);
  res.end(html);
  return true;
}

function sendJson(res: ServerResponse, status: number, body: unknown): Sent {
  return send(res, status, 'application/json; charset=utf-8', JSON.stringify(body));
}

function redirect(res: ServerResponse, location: string): Sent {
  res.writeHead(302, { location, 'cache-control': 'no-store' });
  res.end();
  return true;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      data += chunk;
      if (data.length > 1_000_000) req.destroy(new Error('Corpo grande demais'));
    });
    req.on('end', () => {
      ok(data || '{}');
    });
    req.on('error', fail);
  });
}

/** `structcraft serve`: o serviço online (repos públicos + MCP remoto). */
export function serveSubcommand(io: CliIO, setExit: (code: number) => void): Command {
  return new Command('serve')
    .description('Serviço online: analisa repositórios públicos do GitHub e expõe o MCP em /mcp')
    .addOption(new Option('--port <port>', 'porta').default(process.env['PORT'] ?? '8080'))
    .addOption(new Option('--host <host>', 'interface de rede').default('127.0.0.1'))
    .addOption(
      new Option('--public-url <url>', 'URL pública do serviço').default(
        process.env['STRUCTCRAFT_PUBLIC_URL'] ?? '',
      ),
    )
    .addOption(
      new Option('--demo-url <url>', 'link para a demonstração').default(
        process.env['STRUCTCRAFT_DEMO_URL'] ?? '',
      ),
    )
    .action(async (opts: { port: string; host: string; publicUrl: string; demoUrl: string }) => {
      try {
        const auth = authFromEnv(process.env, opts.publicUrl.replace(/\/$/, ''));
        const running = await startServe({
          port: Number(opts.port),
          host: opts.host,
          ...(opts.publicUrl ? { publicUrl: opts.publicUrl } : {}),
          ...(opts.demoUrl ? { demoUrl: opts.demoUrl } : {}),
          ...(auth ? { auth } : {}),
        });
        io.stdout(
          `StructCraft online em ${running.url} (MCP em ${running.url}mcp${auth ? ', com login pelo GitHub' : ''})\n`,
        );
        await new Promise<void>((done) => {
          const stop = () => {
            void running.close().then(done);
          };
          process.once('SIGINT', stop);
          process.once('SIGTERM', stop);
        });
        setExit(0);
      } catch (error) {
        io.stderr(`Erro: ${redactUrl(error instanceof Error ? error.message : String(error))}\n`);
        setExit(1);
      }
    });
}
