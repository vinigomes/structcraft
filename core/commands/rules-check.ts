import { z } from 'zod';

import { checkRules, effectiveRules } from '../analysis/rules.js';
import { loadModel, locationSchema, modelField, pathField } from './shared.js';
import { defineCommand } from './types.js';

export const rulesCheckCommand = defineCommand({
  name: 'rules-check',
  summary: 'Verifica as regras de arquitetura (camadas e dependências proibidas)',
  input: z.object({ path: pathField, model: modelField }),
  output: z.object({
    usingDefaults: z.boolean(),
    layers: z.array(z.string()),
    violations: z.array(
      z.object({
        rule: z.string(),
        message: z.string(),
        from: z.string(),
        to: z.string(),
        kinds: z.array(z.string()),
        layerFrom: z.string().optional(),
        layerTo: z.string().optional(),
        locations: z.array(locationSchema),
      }),
    ),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const ruleSet = effectiveRules(loaded.config);
    return Promise.resolve({
      usingDefaults: loaded.config.layers === undefined && loaded.config.rules === undefined,
      layers: ruleSet.layers.map((l) => l.name),
      violations: checkRules(loaded.hierarchy, ruleSet),
    });
  },
  format: (o) => {
    const head = `Camadas: ${o.layers.join(' → ')}${o.usingDefaults ? ' (padrão)' : ''}`;
    if (o.violations.length === 0) return `${head}\nNenhuma violação.`;
    const list = o.violations.map(
      (v) =>
        `✗ ${v.message}\n    ${v.from} → ${v.to} [${v.kinds.join(', ')}]\n${v.locations.map((l) => `      ${l.file}:${l.line}`).join('\n')}`,
    );
    return [head, `${o.violations.length} violações:`, ...list].join('\n');
  },
});
