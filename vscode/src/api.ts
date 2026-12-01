import { dirname } from 'node:path';

import { serializePayload } from '../../core/model/payload.js';
import { redactUrl } from '../../core/security/redact.js';
import type { AnalysisResult } from './analysis.js';
import { resolveFileId } from './diagnostics.js';

/**
 * As rotas /api/* que a interface usa no modo "live" (as mesmas do `structcraft ui`),
 * respondidas pela extensão em vez de um servidor HTTP. Sem a API do VS Code, para testar.
 */

export interface ApiRequest {
  method: string;
  path: string;
  body?: string | undefined;
}

export interface ApiResponse {
  status: number;
  contentType: string;
  body?: string;
}

export interface ApiHost {
  current(): AnalysisResult;
  rescan(): Promise<AnalysisResult>;
  openFile(absPath: string, line: number): Promise<void>;
}

const text = (status: number, body: string): ApiResponse => ({
  status,
  contentType: 'text/plain; charset=utf-8',
  body,
});

export function isApiRequest(value: unknown): value is ApiRequest & { id: number } {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v['type'] === 'structcraft:request' &&
    typeof v['id'] === 'number' &&
    typeof v['method'] === 'string' &&
    typeof v['path'] === 'string' &&
    (v['body'] === undefined || typeof v['body'] === 'string')
  );
}

/** Configuração do MCP usando o pacote publicado no npm (a extensão não instala o CLI). */
export function mcpConfig(workspace: string, name = 'structcraft') {
  const command = 'npx';
  const args = ['-y', 'structcraft', 'mcp', workspace];
  const desktopConfig = JSON.stringify({ mcpServers: { [name]: { command, args } } }, null, 2);
  const quote = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
  const claudeCode = `claude mcp add ${name} -- ${[command, ...args].map(quote).join(' ')}`;
  return { workspace, command, args, desktopConfig, claudeCode };
}

/** A análise aceita a pasta ou o próprio structcraft.yml; o MCP quer a pasta. */
export function workspaceDir(target: string): string {
  return /\.ya?ml$/i.test(target) ? dirname(target) : target;
}

export async function handleApi(req: ApiRequest, host: ApiHost): Promise<ApiResponse> {
  const route = `${req.method.toUpperCase()} ${req.path.split('?')[0] ?? ''}`;
  try {
    switch (route) {
      case 'GET /api/payload':
        return {
          status: 200,
          contentType: 'application/json',
          body: serializePayload(host.current().payload),
        };
      case 'POST /api/rescan': {
        const result = await host.rescan();
        return { status: 200, contentType: 'application/json', body: serializePayload(result.payload) };
      }
      case 'POST /api/open': {
        const parsed = JSON.parse(req.body ?? '{}') as { file?: unknown; line?: unknown };
        const abs =
          typeof parsed.file === 'string' ? resolveFileId(host.current().roots, parsed.file) : undefined;
        if (!abs) return text(400, 'Arquivo inválido');
        const line = typeof parsed.line === 'number' && parsed.line > 0 ? Math.floor(parsed.line) : 1;
        await host.openFile(abs, line);
        return { status: 204, contentType: 'text/plain' };
      }
      case 'GET /api/mcp-config':
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(mcpConfig(workspaceDir(host.current().target))),
        };
      default:
        return text(404, 'Não encontrado');
    }
  } catch (error) {
    return text(500, redactUrl(error instanceof Error ? error.message : String(error)));
  }
}
