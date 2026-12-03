import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { CommandRegistry } from '../core/commands/index.js';
import type { AnalysisSource } from '../core/commands/types.js';
import {
  parseRepo,
  RemoteError,
  repoSlug,
  storeKeyOf,
  viewPath,
  type RemoteAnalyzer,
  type RepoRef,
  type StoredAnalysis,
} from '../core/remote/github.js';
import { redactUrl } from '../core/security/redact.js';
import { stableStringify } from '../core/serialize.js';
import { TOOL_NAME, TOOL_VERSION } from '../core/version.js';
import { MAX_REPO_LIST } from './auth/github.js';
import { PROVIDER_NAMES, type AccountContext } from './auth/server.js';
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

/** No modo online nada é gravado: todas as tools só leem (e buscam o repo no GitHub, GitLab ou Bitbucket). */
const REMOTE_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const publicRepoField = z
  .string()
  .describe(
    'Repositório PÚBLICO do GitHub ("dono/repo", "https://github.com/dono/repo" ou ".../tree/<branch>"), do GitLab ("gitlab.com/grupo/projeto" ou ".../-/tree/<branch>") ou do Bitbucket ("bitbucket.org/workspace/repo" ou ".../src/<branch>")',
  );

const accountRepoField = z
  .string()
  .describe(
    'Repositório público ou privado do GitHub ("dono/repo", "https://github.com/dono/repo" ou ".../tree/<branch>"; o app do StructCraft precisa estar instalado nele), do GitLab ("gitlab.com/grupo/projeto" ou ".../-/tree/<branch>"; com o GitLab conectado à conta) ou do Bitbucket ("bitbucket.org/workspace/repo" ou ".../src/<branch>"; com o Bitbucket conectado à conta)',
  );

export interface RemoteMcpOptions {
  registry: CommandRegistry;
  analyzer: RemoteAnalyzer;
  /** URL pública do serviço, para links da interface. */
  publicUrl: string;
  /**
   * Quanto uma tool espera a análise antes de responder "em andamento". Fica abaixo do
   * limite de resposta do API Gateway (30 s) para caber na hospedagem sob demanda.
   */
  waitMs?: number;
  /** Quem chama, quando o login está ligado. Sem isso, só repositórios públicos. */
  account?: AccountContext;
  /** Link pessoal e temporário para a interface de um resultado da conta. */
  viewLink?: (storeKey: string) => string;
}

export const DEFAULT_TOOL_WAIT_MS = Number(process.env['STRUCTCRAFT_TOOL_WAIT_MS'] ?? 25_000);

/** Resposta (não é erro) de quando a análise ainda roda: o modelo deve chamar a tool de novo. */
function pendingResult(ref: RepoRef) {
  const repo = repoSlug(ref);
  const payload = {
    repo,
    status: 'em-andamento',
    message: `A análise de ${repo} ainda está rodando. Chame esta tool de novo em alguns segundos: o resultado fica guardado e a próxima chamada responde na hora.`,
  };
  return {
    content: [{ type: 'text' as const, text: stableStringify(payload) }],
    structuredContent: payload,
  };
}

export function createRemoteMcpServer({
  registry,
  analyzer,
  publicUrl,
  waitMs = DEFAULT_TOOL_WAIT_MS,
  account,
  viewLink,
}: RemoteMcpOptions): McpServer {
  const access = account?.access;
  const repoField = account ? accountRepoField : publicRepoField;
  const kind = account
    ? 'repositório do GitHub, do GitLab ou do Bitbucket, público ou privado'
    : 'repositório público do GitHub, do GitLab ou do Bitbucket';
  const server = new McpServer(
    { name: `${TOOL_NAME}-online`, version: TOOL_VERSION },
    {
      instructions: [
        account
          ? 'StructCraft online analisa a estrutura de repositórios do GitHub, do GitLab e do Bitbucket (TypeScript/JavaScript), inclusive privados, com o acesso que o usuário deu ao StructCraft.'
          : 'StructCraft online analisa a estrutura de repositórios PÚBLICOS do GitHub, do GitLab e do Bitbucket (TypeScript/JavaScript).',
        'Toda tool recebe "repo" (ex.: "expressjs/express", "gitlab.com/grupo/projeto" ou "bitbucket.org/workspace/repo"). A primeira chamada clona e analisa; as seguintes usam o resultado guardado.',
        'Se a resposta vier com status "em-andamento", a análise ainda está rodando: chame a mesma tool de novo em alguns segundos.',
        'IDs de nó seguem "<repo>:<caminho>", ex.: "express:lib/router". Use structcraft_tree para descobrir IDs.',
        'Fluxo sugerido: structcraft_scan → structcraft_cycles / structcraft_rules_check → structcraft_deps / structcraft_matrix → structcraft_simulate.',
        'structcraft_open_ui devolve o link da interface interativa (matriz, mapa nivelado) para mostrar ao usuário.',
        account
          ? 'structcraft_list_repos lista os repositórios que o usuário alcança pelo StructCraft. Se faltar acesso a um repositório, structcraft_account mostra os sites conectados, o link para instalar o app em mais repositórios do GitHub e onde conectar o GitLab.'
          : 'Repositórios privados não funcionam aqui: oriente o usuário a rodar localmente com "npx structcraft mcp-config <pasta>".',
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
        description: `${command.summary} (${kind})`,
        inputSchema: input,
        annotations: REMOTE_ANNOTATIONS,
      },
      async (args: Record<string, unknown>) => {
        try {
          const { repo, ...rest } = args;
          const ref = parseRepo(String(repo));
          const result = await analyzer.analyzeWithin(ref, waitMs, access);
          if (result.status === 'pending') return pendingResult(ref);
          const { analysis } = result;
          // sem disco: os comandos leem a análise guardada (o clone já foi apagado)
          const forced: Record<string, unknown> = name === 'scan' ? { save: false } : {};
          const output = await registry.invoke(
            name,
            { ...rest, ...forced },
            { cwd: '/', source: sourceOf(analysis) },
          );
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
      description: account
        ? 'Link pessoal da interface interativa (matriz, mapa nivelado, achados, simulação), válido por 15 minutos'
        : 'Link da interface interativa (matriz, mapa nivelado, achados, simulação) para um repositório público',
      inputSchema: z.object({ repo: repoField }),
      annotations: REMOTE_ANNOTATIONS,
    },
    async (args: { repo: string }) => {
      try {
        const ref = parseRepo(args.repo);
        const result = await analyzer.analyzeWithin(ref, waitMs, access);
        if (result.status === 'pending') return pendingResult(ref);
        const { analysis } = result;
        // com login, o resultado é da conta: link assinado e temporário, nunca /r/<dono>/<repo>
        const url =
          analysis.scope && viewLink
            ? viewLink(storeKeyOf(analysis))
            : `${publicUrl.replace(/\/$/, '')}${viewPath(ref)}`;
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

  if (account) {
    server.registerTool(
      toolName('account'),
      {
        title: 'account',
        description:
          'Conta conectada ao StructCraft: provedores vinculados e link para dar acesso a mais repositórios',
        inputSchema: z.object({}),
        annotations: REMOTE_ANNOTATIONS,
      },
      () => {
        const sites = Object.fromEntries(
          Object.entries(account.logins).map(([site, login]) => [site, { login, conectado: true }]),
        );
        const contaUrl = `${publicUrl.replace(/\/$/, '')}/conta`;
        const payload = {
          ...sites,
          ...(account.installUrl ? { instalarApp: account.installUrl } : {}),
          ...(account.connectable.length > 0
            ? { conectarMais: { sites: account.connectable, url: contaUrl } }
            : {}),
          mensagem: [
            account.logins.github
              ? 'No GitHub, o StructCraft lê só os repositórios em que o app dele está instalado; para analisar outro, instale o app nele.'
              : '',
            account.logins.gitlab
              ? 'No GitLab, o StructCraft lê os projetos que a conta conectada acessa.'
              : '',
            account.logins.bitbucket
              ? 'No Bitbucket, o StructCraft lê os repositórios dos workspaces de que a conta conectada é membro.'
              : '',
            account.connectable.length > 0
              ? `Para conectar ${account.connectable.map((p) => `o ${PROVIDER_NAMES[p]}`).join(' e ')}, abra ${contaUrl}.`
              : '',
          ]
            .filter(Boolean)
            .join(' '),
        };
        return {
          content: [{ type: 'text' as const, text: stableStringify(payload) }],
          structuredContent: payload,
        };
      },
    );
  }

  if (account) {
    server.registerTool(
      toolName('list-repos'),
      {
        title: 'list-repos',
        description:
          'Repositórios do GitHub, do GitLab e do Bitbucket, públicos e privados, que o usuário alcança pelo StructCraft e pode analisar aqui',
        inputSchema: z.object({
          filter: z
            .string()
            .max(100)
            .optional()
            .describe('Trecho do nome para filtrar, sem diferenciar maiúsculas (ex.: "api")'),
          limit: z
            .number()
            .int()
            .min(1)
            .max(MAX_REPO_LIST)
            .optional()
            .describe('Quantos repositórios no máximo (padrão 200)'),
        }),
        annotations: REMOTE_ANNOTATIONS,
      },
      async (args: { filter?: string | undefined; limit?: number | undefined }) => {
        try {
          const filter = args.filter?.trim().toLowerCase() ?? '';
          // com filtro, lê até o teto e corta depois, para o filtro não perder repositórios
          const limit = args.limit ?? 200;
          const list = await account.listRepos(filter ? MAX_REPO_LIST : limit);
          const matching = filter
            ? list.repos.filter((r) => r.repo.toLowerCase().includes(filter))
            : list.repos;
          const repos = matching.slice(0, limit).map((r) => ({
            repo: r.repo,
            privado: r.private,
            branchPadrao: r.defaultBranch,
          }));
          const truncated = list.truncated || matching.length > repos.length;
          const payload = {
            ...account.logins,
            total: repos.length,
            repositorios: repos,
            ...(truncated ? { incompleta: true } : {}),
            ...(list.problems ? { avisos: list.problems.map((p) => redactUrl(p.message)) } : {}),
            ...(account.installUrl ? { instalarApp: account.installUrl } : {}),
            mensagem:
              repos.length === 0
                ? filter
                  ? 'Nenhum repositório com esse nome. Para incluir outro do GitHub, instale o app do StructCraft nele.'
                  : 'Nenhum repositório disponível. Para analisar um repositório do GitHub, instale o app do StructCraft nele.'
                : 'Use o campo "repo" em qualquer tool do StructCraft. Para incluir outro repositório do GitHub, instale o app do StructCraft nele.',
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

  return server;
}

function sourceOf(analysis: StoredAnalysis): AnalysisSource {
  return {
    model: analysis.model,
    config: analysis.config,
    ...(analysis.baseline ? { baseline: analysis.baseline } : {}),
  };
}

function errorResult(error: unknown) {
  const message = error instanceof RemoteError || error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: 'text' as const, text: redactUrl(message) }] };
}
