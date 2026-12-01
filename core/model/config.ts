import { z } from 'zod';

/**
 * Formato de structcraft.yml (SPEC §5.3 e §6.5). Sem dependências de Node: também é usado pela UI.
 */

export const severitySchema = z
  .enum(['error', 'warning'])
  .describe('error barra o rules-check e o gate de CI; warning só avisa');

export const layerSchema = z.strictObject({
  name: z.string().min(1),
  match: z.array(z.string().min(1)).min(1),
  /**
   * Lista explícita de camadas das quais esta pode depender (além dela mesma).
   * Quando presente, substitui a regra de ordem (cima → baixo) para as dependências que saem desta camada.
   */
  mayDependOn: z
    .array(z.string().min(1))
    .optional()
    .describe('Camadas das quais esta pode depender; substitui a regra de ordem para esta camada'),
});

/** Campos comuns a toda regra da lista `rules`. */
const ruleCommon = {
  /** Identificador estável: entra na chave da violação (e do baseline) no lugar do índice. */
  id: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'use letras, números, ".", "_" ou "-"')
    .optional()
    .describe('Identificador estável da regra (chave das violações e do baseline)'),
  /** Texto livre exibido junto da violação. */
  reason: z.string().optional(),
  severity: severitySchema.optional(),
};

export const forbidRuleSchema = z.strictObject({
  forbid: z.strictObject({
    from: z.string().min(1),
    to: z.string().min(1),
    unlessSameModule: z.boolean().optional(),
  }),
  ...ruleCommon,
});

export const noCyclesRuleSchema = z.strictObject({
  /** Glob(s) do escopo: proíbe ciclos cujos membros estejam todos dentro dele. Use "**" para o repo todo. */
  noCycles: z
    .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
    .describe('Glob(s) do escopo onde ciclos são proibidos ("**" = tudo)'),
  ...ruleCommon,
});

export const ruleSchema = z.union([forbidRuleSchema, noCyclesRuleSchema]);

export const repoSchema = z.object({
  path: z.string().min(1),
  /** Nome usado no ID dos nós; padrão: nome da pasta. */
  name: z.string().min(1).optional(),
});

export const configSchema = z
  .object({
    workspace: z.string().min(1).optional(),
    repos: z.array(repoSchema).optional(),
    internalPackages: z.array(z.string()).optional(),
    submodules: z.enum(['resolve', 'boundary', 'ignore']).optional(),
    /** Globs (relativos a cada repo) a ignorar além de node_modules/dist. */
    exclude: z.array(z.string()).optional(),
    layers: z.array(layerSchema).optional(),
    rules: z.array(ruleSchema).optional(),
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
  })
  .superRefine((config, ctx) => {
    const names = new Set<string>();
    config.layers?.forEach((layer, i) => {
      if (names.has(layer.name))
        ctx.addIssue({
          code: 'custom',
          path: ['layers', i, 'name'],
          message: `camada "${layer.name}" declarada mais de uma vez`,
        });
      names.add(layer.name);
    });
    config.layers?.forEach((layer, i) => {
      layer.mayDependOn?.forEach((target, j) => {
        if (!names.has(target))
          ctx.addIssue({
            code: 'custom',
            path: ['layers', i, 'mayDependOn', j],
            message: `camada "${target}" não existe em layers`,
          });
      });
    });
    const ids = new Set<string>();
    config.rules?.forEach((rule, i) => {
      if (rule.id === undefined) return;
      if (ids.has(rule.id))
        ctx.addIssue({ code: 'custom', path: ['rules', i, 'id'], message: `id "${rule.id}" repetido` });
      ids.add(rule.id);
    });
  });

export type StructcraftConfig = z.infer<typeof configSchema>;
export type LayerConfig = z.infer<typeof layerSchema>;
export type ForbidRule = z.infer<typeof forbidRuleSchema>;
export type NoCyclesRule = z.infer<typeof noCyclesRuleSchema>;
export type RuleConfig = z.infer<typeof ruleSchema>;
export type Severity = z.infer<typeof severitySchema>;

/** Regras padrão, baseadas na estrutura router → controller → service/handlers → dao/schema. */
export const DEFAULT_LAYERS: LayerConfig[] = [
  { name: 'entrada', match: ['**/router.ts', '**/routes.ts', '**/proxy.ts'] },
  { name: 'controle', match: ['**/controller.ts'] },
  { name: 'aplicação', match: ['**/handlers/**', '**/*.handler.ts', '**/service.ts'] },
  { name: 'dados', match: ['**/dao.ts', '**/schema.ts'] },
];

export const DEFAULT_EXCESS = { width: 25, fanOut: 10, alpha: 1, threshold: 0 } as const;
