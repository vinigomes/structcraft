import { z } from 'zod';

import { configSchema } from './config.js';

/** URL pública do JSON Schema do structcraft.yml (para `# yaml-language-server: $schema=...`). */
export const CONFIG_SCHEMA_URL =
  'https://raw.githubusercontent.com/vinigomes/structcraft/main/schema/structcraft.schema.json';

/**
 * JSON Schema do structcraft.yml, gerado do schema zod (fonte única).
 * Versionado em schema/structcraft.schema.json; o teste tests/core/config-schema.test.ts mantém os dois iguais.
 */
export function configJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(configSchema, { io: 'input', unrepresentable: 'any' }) as Record<
    string,
    unknown
  >;
  return {
    ...generated,
    $id: CONFIG_SCHEMA_URL,
    title: 'structcraft.yml',
    description: 'Configuração do StructCraft: workspace, camadas e regras de arquitetura.',
  };
}
