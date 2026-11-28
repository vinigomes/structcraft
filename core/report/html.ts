import { existsSync, readFileSync } from 'node:fs';

import type { StructcraftConfig } from '../model/config.js';
import { PAYLOAD_PLACEHOLDER, serializePayload, type UiPayload } from '../model/payload.js';
import type { Model } from '../model/types.js';
import { appTemplatePath } from '../paths.js';
import { TOOL_NAME, TOOL_VERSION } from '../version.js';

export function buildPayload(model: Model, config: StructcraftConfig, mode: UiPayload['mode']): UiPayload {
  return { schemaVersion: 1, mode, tool: { name: TOOL_NAME, version: TOOL_VERSION }, model, config };
}

/** Injeta o payload no HTML da interface. */
export function renderAppHtml(payload: UiPayload): string {
  const template = appTemplatePath();
  if (!existsSync(template)) {
    throw new Error('Interface não compilada: rode "npm run build:app" (ou instale o pacote publicado).');
  }
  const html = readFileSync(template, 'utf8');
  if (!html.includes(PAYLOAD_PLACEHOLDER)) throw new Error('Template da interface sem marcador de dados');
  const title = `${payload.model.workspace} — StructCraft`;
  return html
    .replace(PAYLOAD_PLACEHOLDER, () => serializePayload(payload))
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title.replace(/[<&]/g, '')}</title>`);
}
