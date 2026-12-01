import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';

import { Command, Option } from 'commander';

import { createRegistry } from '../core/commands/index.js';
import { isInside } from '../core/extract/resolver.js';
import { scanWorkspace } from '../core/extract/scan.js';
import { serializePayload, type UiPayload } from '../core/model/payload.js';
import { readSavedHistory } from '../core/commands/history.js';
import { buildPayload, renderAppHtml } from '../core/report/html.js';
import { redactUrl } from '../core/security/redact.js';
import type { CliIO } from './program.js';

/** Cabeçalho exigido nas chamadas de API: força preflight de CORS e bloqueia sites de terceiros. */
export const API_HEADER = 'x-structcraft';

export interface UiServerOptions {
  target: string;
  port: number;
  /** Abre arquivo:linha no editor; padrão: `code -g`. Injetável para testes. */
  openFile?: (absPath: string, line: number) => void;
}

export interface UiServer {
  server: Server;
  url: string;
  close(): Promise<void>;
}

/**
 * Servidor local da interface (`structcraft ui`). Escuta só em 127.0.0.1.
 * A lógica de análise roda no navegador (core/analysis); o servidor só varre o código e abre arquivos.
 */
export async function startUiServer(options: UiServerOptions): Promise<UiServer> {
  let state = scan(options.target);
  const openFile = options.openFile ?? defaultOpenFile;

  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      send(
        res,
        500,
        'text/plain; charset=utf-8',
        redactUrl(error instanceof Error ? error.message : String(error)),
      );
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = (server.address() as AddressInfo).port;
    const host = req.headers.host ?? '';
    // Proteção contra DNS rebinding: só aceita o próprio endereço local.
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      send(res, 403, 'text/plain; charset=utf-8', 'Host não permitido');
      return;
    }
    const url = new URL(req.url ?? '/', `http://${host}`);

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      send(res, 200, 'text/html; charset=utf-8', renderAppHtml(state.payload));
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      send(res, 404, 'text/plain; charset=utf-8', 'Não encontrado');
      return;
    }
    if (req.headers[API_HEADER] !== '1') {
      send(res, 403, 'text/plain; charset=utf-8', `Cabeçalho ${API_HEADER} ausente`);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/payload') {
      send(res, 200, 'application/json', serializePayload(state.payload));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/mcp-config') {
      const config = await createRegistry().invoke(
        'mcp-config',
        { path: options.target },
        { cwd: options.target },
      );
      send(res, 200, 'application/json', JSON.stringify(config));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/rescan') {
      state = scan(options.target);
      send(res, 200, 'application/json', serializePayload(state.payload));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/open') {
      const body = JSON.parse(await readBody(req)) as { file?: unknown; line?: unknown };
      const abs = typeof body.file === 'string' ? resolveFileId(state.roots, body.file) : undefined;
      if (!abs) {
        send(res, 400, 'text/plain; charset=utf-8', 'Arquivo inválido');
        return;
      }
      openFile(abs, typeof body.line === 'number' && body.line > 0 ? Math.floor(body.line) : 1);
      send(res, 204, 'text/plain', '');
      return;
    }
    send(res, 404, 'text/plain; charset=utf-8', 'Não encontrado');
  }

  await new Promise<void>((ok) => server.listen(options.port, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((ok, fail) => {
        server.close((err) => {
          if (err) fail(err);
          else ok();
        });
      }),
  };
}

function scan(target: string): { payload: UiPayload; roots: Record<string, string> } {
  const { model, workspace, roots } = scanWorkspace(target);
  const history = readSavedHistory(workspace);
  return {
    payload: { ...buildPayload(model, workspace.config, 'live'), ...(history ? { history } : {}) },
    roots,
  };
}

/** Converte "<repo>:<caminho>" em caminho absoluto, garantindo que fica dentro do repo. */
export function resolveFileId(roots: Record<string, string>, fileId: string): string | undefined {
  const idx = fileId.indexOf(':');
  if (idx <= 0) return undefined;
  const root = roots[fileId.slice(0, idx)];
  if (!root) return undefined;
  const abs = resolve(root, fileId.slice(idx + 1));
  if (!isInside(root, abs) || !existsSync(abs)) return undefined;
  return abs;
}

function defaultOpenFile(absPath: string, line: number): void {
  const editor = process.env['STRUCTCRAFT_EDITOR'] ?? 'code';
  const child = spawn(editor, ['-g', `${absPath}:${line}`], {
    stdio: 'ignore',
    detached: true,
    shell: process.platform === 'win32',
  });
  child.on('error', () => undefined);
  child.unref();
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => undefined);
  child.unref();
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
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
      ok(data);
    });
    req.on('error', fail);
  });
}

/** Subcomando `ui` do CLI (adaptador de longa duração: não passa pelo registro de comandos). */
export function uiSubcommand(io: CliIO, setExit: (code: number) => void): Command {
  return new Command('ui')
    .description('Abre a interface (matriz, mapa nivelado, simulação) num servidor local')
    .argument('[path]', 'pasta do repo/workspace ou structcraft.yml (padrão: .)')
    .addOption(new Option('--port <port>', 'porta (padrão: aleatória)').default('0'))
    .option('--no-open', 'não abre o navegador')
    .option('--exit-with-stdin', 'encerra quando o stdin fechar (usado pelo app desktop)')
    .action(
      async (path: string | undefined, opts: { port: string; open: boolean; exitWithStdin?: boolean }) => {
        try {
          const target = resolve(io.cwd, path ?? '.');
          if (!existsSync(join(target))) throw new Error(`Caminho não encontrado: ${path ?? '.'}`);
          io.stderr('Analisando o código…\n');
          const ui = await startUiServer({ target, port: Number(opts.port) });
          io.stdout(`StructCraft rodando em ${ui.url}\nCtrl+C para encerrar.\n`);
          if (opts.open) openBrowser(ui.url);
          await new Promise<void>((done) => {
            const stop = () => {
              void ui.close().then(done);
            };
            process.once('SIGINT', stop);
            process.once('SIGTERM', stop);
            if (opts.exitWithStdin) {
              process.stdin.on('end', stop);
              process.stdin.on('close', stop);
              process.stdin.resume();
            }
          });
          setExit(0);
        } catch (error) {
          io.stderr(`Erro: ${redactUrl(error instanceof Error ? error.message : String(error))}\n`);
          setExit(1);
        }
      },
    );
}
