import type { StructcraftConfig } from './config.js';
import type { HistorySeries } from './history.js';
import type { Model } from './types.js';

/**
 * O que a UI recebe: embutido no HTML (relatório e `structcraft ui`).
 * Sem caminhos absolutos da máquina: o relatório pode ser compartilhado.
 */
export interface UiPayload {
  schemaVersion: 1;
  /** report = arquivo estático; live = servido por `structcraft ui` (permite reanalisar e abrir no editor). */
  mode: 'report' | 'live';
  tool: { name: string; version: string };
  model: Model;
  config: StructcraftConfig;
  /** Evolução ao longo dos commits (de `structcraft history`), quando existir. */
  history?: HistorySeries;
  /** Visão inicial da interface (padrão: matriz). */
  view?: 'history';
}

export const PAYLOAD_ELEMENT_ID = 'structcraft-data';
export const PAYLOAD_PLACEHOLDER = '"__STRUCTCRAFT_PAYLOAD__"';

/** JSON seguro para ir dentro de <script type="application/json">. */
export function serializePayload(payload: UiPayload): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
    .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029');
}
