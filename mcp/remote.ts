import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { CommandRegistry } from '../core/commands/index.js';
import { parseRepo, RemoteError, repoSlug, type RemoteAnalyzer } from '../core/remote/github.js';
import { redactUrl } from '../core/security/redact.js';
import { stableStringify } from '../core/serialize.js';
import { TOOL_NAME, TOOL_VERSION } from '../core/version.js';
import { toolName } from './server.js';

/**
 * Comandos expostos no MCP remoto. Ficam de fora os que gravam arquivos no servidor
 * (report, baseline-save, mcp-config) — no modo online nada é escrito fora do cache.
 */
const REMOTE_COMMANDS = [
  'scan',
  'tree',
  'deps',
  'matrix',
  'cycles',
  'levels',
  'excess',
  'rules-check',
  'simulate',
  'check',
];

/** Campos que apontariam para o sistema de arquivos do servidor: removidos do schema remoto. */
const LOCAL_FIELDS = ['path', 'model', 'save', 'out', 'actionsFile', 'baseline'];

/** No modo online nada é gravado: todas as tools só leem (e buscam o repo no GitHub). */
const REMOTE_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const repoField = z
  .string()
  .describe(
    'Repositório PÚBLICO do GitHub: "dono/repo", "https://github.com/dono/repo" ou ".../tree/<branch>"',
  );

export interface RemoteMcpOptions {
  registry: CommandRegistry;
  analyzer: RemoteAnalyzer;
  /** URL pública do serviço, para links da interface. */
  publicUrl: string;
}

export function createRemoteMcpServer({ registry, analyzer, publicUrl }: RemoteMcpOptions): McpServer {
  const server = new McpServer(
    { name: `${TOOL_NAME}-online`, version: TOOL_VERSION },
    {
      instructions: [
        'StructCraft online analisa a estrutura de repositórios PÚBLICOS do GitHub (TypeScript/JavaScript).',
        'Toda tool recebe "repo" (ex.: "expressjs/express"). A primeira chamada clona e analisa (pode levar até um minuto); as seguintes usam cache.',
        'IDs de nó seguem "<repo>:<caminho>", ex.: "express:lib/router". Use structcraft_tree para descobrir IDs.',
        'Fluxo sugerido: structcraft_scan → structcraft_cycles / structcraft_rules_check → structcraft_deps / structcraft_matrix → structcraft_simulate.',
        'structcraft_open_ui devolve o link da interface interativa (matriz, mapa nivelado) para mostrar ao usuário.',
        'Repositórios privados não funcionam aqui: oriente o usuário a rodar localmente com "npx structcraft mcp-config <pasta>".',
      ].join(' '),
    },
  );

  for (const name of REMOTE_COMMANDS) {
    const command = registry.get(name);
    const keep = Object.fromEntries(
      Object.entries(command.input.shape).filter(([k]) => !LOCAL_FIELDS.includes(k)),
    );
    const input = z.object({ repo: repoField, ...keep });

    server.registerTool(
      toolName(name),
      {
        title: name,
        description: `${command.summary} (repositório público do GitHub)`,
        inputSchema: input,
        annotations: REMOTE_ANNOTATIONS,
      },
      async (args: Record<string, unknown>) => {
        try {
          const { repo, ...rest } = args;
          const analysis = await analyzer.analyze(parseRepo(String(repo)));
          const forced: Record<string, unknown> = { path: analysis.dir, model: analysis.modelPath };
          if (name === 'scan') forced['save'] = false;
          const output = await registry.invoke(name, { ...rest, ...forced }, { cwd: analysis.dir });
          const payload = {
            repo: analysis.key,
            commit: analysis.sha,
            ...(output as Record<string, unknown>),
          };
          return {
            content: [{ type: 'text' as const, text: stableStringify(payload) }],
            structuredContent: payload,
          };
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  }

  server.registerTool(
    toolName('open-ui'),
    {
      title: 'open-ui',
      description:
        'Link da interface interativa (matriz, mapa nivelado, achados, simulação) para um repositório público',
      inputSchema: z.object({ repo: repoField }),
      annotations: REMOTE_ANNOTATIONS,
    },
    async (args: { repo: string }) => {
      try {
        const ref = parseRepo(args.repo);
        const analysis = await analyzer.analyze(ref);
        const url = `${publicUrl.replace(/\/$/, '')}/r/${ref.owner}/${ref.repo}${ref.ref ? `?ref=${encodeURIComponent(ref.ref)}` : ''}`;
        const payload = { repo: repoSlug(ref), commit: analysis.sha, url };
        return {
          content: [{ type: 'text' as const, text: stableStringify(payload) }],
          structuredContent: payload,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

function errorResult(error: unknown) {
  const message = error instanceof RemoteError || error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: 'text' as const, text: redactUrl(message) }] };
}
