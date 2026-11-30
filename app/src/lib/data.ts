import { PAYLOAD_ELEMENT_ID, type UiPayload } from '../../../core/model/payload.js';
import type { SourceLocation } from '../../../core/model/types.js';

/** Lê o payload embutido no HTML. Em desenvolvimento (vite dev), cai para /api/payload. */
export async function loadPayload(): Promise<UiPayload> {
  const el = document.getElementById(PAYLOAD_ELEMENT_ID);
  const text = el?.textContent.trim() ?? '';
  if (text && !text.includes('__STRUCTCRAFT_PAYLOAD__')) {
    return JSON.parse(text) as UiPayload;
  }
  const res = await fetch('/api/payload', { headers: { 'x-structcraft': '1' } });
  if (!res.ok)
    throw new Error('Nenhum modelo embutido. Abra pelo comando "structcraft ui" ou "structcraft report".');
  return (await res.json()) as UiPayload;
}

/** Reanalisa o código (só no modo live). */
export async function rescan(): Promise<UiPayload> {
  const res = await fetch('/api/rescan', { method: 'POST', headers: { 'x-structcraft': '1' } });
  if (!res.ok) throw new Error(`Falha ao reanalisar: ${await res.text()}`);
  return (await res.json()) as UiPayload;
}

/** Abre arquivo:linha no editor (só no modo live). */
export async function openInEditor(location: SourceLocation): Promise<void> {
  const res = await fetch('/api/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-structcraft': '1' },
    body: JSON.stringify(location),
  });
  if (!res.ok) throw new Error(await res.text());
}

export function download(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export interface McpConfig {
  workspace: string;
  command: string;
  args: string[];
  desktopConfig: string;
  claudeCode: string;
}

/** Configuração do servidor MCP com os caminhos desta máquina (só no modo live). */
export async function loadMcpConfig(): Promise<McpConfig> {
  const res = await fetch('/api/mcp-config', { headers: { 'x-structcraft': '1' } });
  if (!res.ok) throw new Error(`Não foi possível gerar a configuração: ${await res.text()}`);
  return (await res.json()) as McpConfig;
}
