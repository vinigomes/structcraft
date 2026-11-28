import { z } from 'zod';

/**
 * Formato de structcraft.yml (SPEC §5.3 e §6.5). Sem dependências de Node: também é usado pela UI.
 */

export const layerSchema = z.object({
  name: z.string().min(1),
  match: z.array(z.string().min(1)).min(1),
});

export const forbidRuleSchema = z.object({
  forbid: z.object({
    from: z.string().min(1),
    to: z.string().min(1),
    unlessSameModule: z.boolean().optional(),
  }),
  /** Texto livre exibido junto da violação. */
  reason: z.string().optional(),
});

export const repoSchema = z.object({
  path: z.string().min(1),
  /** Nome usado no ID dos nós; padrão: nome da pasta. */
  name: z.string().min(1).optional(),
});

export const configSchema = z.object({
  workspace: z.string().min(1).optional(),
  repos: z.array(repoSchema).optional(),
  internalPackages: z.array(z.string()).optional(),
  submodules: z.enum(['resolve', 'boundary', 'ignore']).optional(),
  /** Globs (relativos a cada repo) a ignorar além de node_modules/dist. */
  exclude: z.array(z.string()).optional(),
  layers: z.array(layerSchema).optional(),
  rules: z.array(forbidRuleSchema).optional(),
  strict: z.boolean().optional(),
  analysis: z
    .object({
      /** Arestas type-only contam para ciclos e levelização? Padrão: false (SPEC §6.2). */
      typeOnlyInCycles: z.boolean().optional(),
      /** Imports nomeados apontam para o arquivo que declara o símbolo, atravessando barris (index.ts). Padrão: true. */
      followBarrels: z.boolean().optional(),
    })
    .optional(),
  excess: z
    .object({
      width: z.number().int().positive().optional(),
      fanOut: z.number().positive().optional(),
      alpha: z.number().nonnegative().optional(),
      /** Limite acima do qual `check` considera regressão. */
      threshold: z.number().nonnegative().optional(),
    })
    .optional(),
});

export type StructcraftConfig = z.infer<typeof configSchema>;
export type LayerConfig = z.infer<typeof layerSchema>;
export type ForbidRule = z.infer<typeof forbidRuleSchema>;

/** Regras padrão, baseadas na estrutura router → controller → service/handlers → dao/schema. */
export const DEFAULT_LAYERS: LayerConfig[] = [
  { name: 'entrada', match: ['**/router.ts', '**/routes.ts', '**/proxy.ts'] },
  { name: 'controle', match: ['**/controller.ts'] },
  { name: 'aplicação', match: ['**/handlers/**', '**/*.handler.ts', '**/service.ts'] },
  { name: 'dados', match: ['**/dao.ts', '**/schema.ts'] },
];

export const DEFAULT_EXCESS = { width: 25, fanOut: 10, alpha: 1, threshold: 0 } as const;
