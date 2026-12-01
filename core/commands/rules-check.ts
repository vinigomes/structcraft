import { z } from 'zod';

import { checkRules, effectiveRules } from '../analysis/rules.js';
import { loadModel, locationSchema, modelField, pathField } from './shared.js';
import { defineCommand } from './types.js';

/**
 * Contrato da saída (--json / MCP): documentado em docs/regras-de-arquitetura.md.
 * Mudanças aqui devem ser só aditivas — a extensão do VS Code e a GitHub Action leem este formato.
 */
export const rulesCheckCommand = defineCommand({
  name: 'rules-check',
  summary: 'Verifica as regras de arquitetura (camadas, dependências proibidas e ciclos proibidos)',
  input: z.object({
    path: pathField,
    model: modelField,
    failOn: z
      .enum(['error', 'warning', 'never'])
      .default('error')
      .describe('Severidade mínima que faz o comando sair com código 1 (padrão: error)'),
  }),
  output: z.object({
    /** true quando nenhuma violação atinge a severidade de failOn. */
    passed: z.boolean(),
    usingDefaults: z.boolean(),
    layers: z.array(z.string()),
    errors: z.number(),
    warnings: z.number(),
    violations: z.array(
      z.object({
        rule: z.string(),
        severity: z.enum(['error', 'warning']),
        message: z.string(),
        from: z.string(),
        to: z.string(),
        kinds: z.array(z.string()),
        layerFrom: z.string().optional(),
        layerTo: z.string().optional(),
        cycle: z.array(z.string()).optional(),
        locations: z.array(locationSchema),
      }),
    ),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const ruleSet = effectiveRules(loaded.config);
    const violations = checkRules(loaded.hierarchy, ruleSet);
    const errors = violations.filter((v) => v.severity === 'error').length;
    const warnings = violations.length - errors;
    const passed = input.failOn === 'never' || (errors === 0 && (input.failOn === 'error' || warnings === 0));
    return Promise.resolve({
      passed,
      usingDefaults: loaded.config.layers === undefined && loaded.config.rules === undefined,
      layers: ruleSet.layers.map((l) => l.name),
      errors,
      warnings,
      violations,
    });
  },
  format: (o) => {
    const head = `Camadas: ${o.layers.join(' → ')}${o.usingDefaults ? ' (padrão)' : ''}`;
    if (o.violations.length === 0) return `${head}\nNenhuma violação.`;
    const list = o.violations.map(
      (v) =>
        `${v.severity === 'error' ? '✗' : '!'} ${v.message}\n    ${v.from} → ${v.to} [${v.kinds.join(', ')}]\n${v.locations.map((l) => `      ${l.file}:${l.line}`).join('\n')}`,
    );
    const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
    const counts = `${n(o.violations.length, 'violação', 'violações')} (${n(o.errors, 'erro', 'erros')}, ${n(o.warnings, 'aviso', 'avisos')}):`;
    return [head, counts, ...list].join('\n');
  },
  exitCode: (o) => (o.passed ? 0 : 1),
});
