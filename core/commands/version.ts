import { z } from 'zod';

import { TOOL_NAME, TOOL_VERSION } from '../version.js';
import { defineCommand } from './types.js';

export const versionCommand = defineCommand({
  name: 'version',
  summary: 'Mostra nome e versão da ferramenta',
  input: z.object({}),
  output: z.object({
    name: z.string(),
    version: z.string(),
  }),
  run() {
    return Promise.resolve({ name: TOOL_NAME, version: TOOL_VERSION });
  },
  format: (out) => `${out.name} ${out.version}`,
});
