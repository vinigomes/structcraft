import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { activate } from '../src/extension.js';
import { FETCH_SHIM } from '../src/webview-html.js';
import * as fake from './fake-vscode.js';
import { EXT_ROOT, fixture } from './helpers.js';

const until = async (check: () => boolean, ms = 30000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('tempo esgotado');
    await new Promise((r) => setTimeout(r, 20));
  }
};

const folder = (name: string, index = 0) => ({ uri: vscode.Uri.file(fixture(name)), name, index });

describe('extensão (com API do VS Code simulada)', () => {
  let context: { subscriptions: { dispose(): unknown }[]; extensionPath: string; extensionUri: vscode.Uri };

  beforeEach(() => {
    fake.reset();
    context = { subscriptions: [], extensionPath: EXT_ROOT, extensionUri: vscode.Uri.file(EXT_ROOT) };
  });

  afterEach(() => {
    for (const d of context.subscriptions) d.dispose();
  });

  it('analisa ao abrir e publica os avisos nos arquivos', async () => {
    fake.state.folders = [folder('layers')];
    activate(context as unknown as vscode.ExtensionContext);
    await until(() => fake.state.diagnostics.size > 0 && !fake.state.status.text.includes('sync'));

    const dao =
      fake.state.diagnostics.get(join(fixture('layers'), 'src', 'modules', 'order', 'dao.ts')) ?? [];
    expect(dao.map((d) => d.code)).toContain('rule-violation');
    expect(dao[0]?.source).toBe('StructCraft');
    expect(dao[0]?.severity).toBe(fake.DiagnosticSeverity.Warning);
    expect(dao[0]?.range.start.line).toBe(0);
    expect(fake.state.status.text).toBe('$(type-hierarchy) 1 ciclo · 3 violações');
    expect(fake.state.status.visible).toBe(true);
    expect(fake.state.messages.some((m) => m.startsWith('[layers] 7 arquivos'))).toBe(true);

    // Mudar a gravidade não reanalisa: só refaz os avisos.
    fake.state.config['severity.rules'] = 'error';
    fake.state.configChanged.fire({
      affectsConfiguration: (s) => s === 'structcraft' || s === 'structcraft.severity.rules',
    });
    const again =
      fake.state.diagnostics.get(join(fixture('layers'), 'src', 'modules', 'order', 'dao.ts')) ?? [];
    expect(again.find((d) => d.code === 'rule-violation')?.severity).toBe(fake.DiagnosticSeverity.Error);

    await fake.state.commands.get('structcraft.clearDiagnostics')?.();
    expect(fake.state.diagnostics.size).toBe(0);
  });

  it('não analisa sozinho pasta que não parece projeto JS/TS', async () => {
    fake.state.folders = [folder('angular-basic')];
    activate(context as unknown as vscode.ExtensionContext);
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.state.status.visible).toBe(false);

    // Pelo comando, analisa mesmo assim.
    await fake.state.commands.get('structcraft.analyze')?.();
    expect(fake.state.status.visible).toBe(true);
    expect(fake.state.status.text).toContain('sem ciclos nem violações');
  });

  it('reanalisa depois de salvar um arquivo TS', async () => {
    fake.state.folders = [folder('minimal-cycle')];
    fake.state.config['analyzeOnOpen'] = false;
    activate(context as unknown as vscode.ExtensionContext);
    expect(fake.state.status.visible).toBe(false);
    fake.state.saved.fire({
      uri: fake.Uri.file(join(fixture('minimal-cycle'), 'src', 'a.ts')),
      languageId: 'markdown',
    });
    fake.state.saved.fire({
      uri: fake.Uri.file(join(fixture('minimal-cycle'), 'src', 'a.ts')),
      languageId: 'typescript',
    });
    await until(() => fake.state.diagnostics.size > 0);
    expect([...fake.state.diagnostics.keys()]).toEqual([join(fixture('minimal-cycle'), 'src', 'c.ts')]);
  });

  it('mostra erro de configuração sem derrubar a extensão', async () => {
    fake.state.folders = [folder('layers')];
    fake.state.config['analyzeOnOpen'] = false;
    fake.state.config['path'] = 'nao-existe';
    activate(context as unknown as vscode.ExtensionContext);
    await fake.state.commands.get('structcraft.analyze')?.();
    expect(fake.state.messages.some((m) => m.startsWith('erro: StructCraft: Caminho não encontrado'))).toBe(
      true,
    );
    expect(fake.state.status.text).toBe('$(warning) StructCraft');
  });

  it('abre o painel com a interface e atende as rotas dela', async () => {
    fake.state.folders = [folder('layers')];
    fake.state.config['analyzeOnOpen'] = false;
    activate(context as unknown as vscode.ExtensionContext);
    await fake.state.commands.get('structcraft.openStructure')?.();

    expect(fake.state.panels).toHaveLength(1);
    const panel = fake.state.panels[0];
    if (!panel) throw new Error('sem painel');
    expect(panel.title).toBe('StructCraft — layers');
    expect(panel.webview.html).toContain('"workspace":"layers"');
    expect(panel.webview.html).toContain('Content-Security-Policy');

    // Liga o shim da interface ao painel, como acontece dentro do webview.
    const listeners: ((e: { data: unknown }) => void)[] = [];
    const win = {
      fetch: () => Promise.reject(new Error('sem rede')),
      addEventListener: (_t: string, l: (e: { data: unknown }) => void) => listeners.push(l),
    };
    panel.onPost = (data) => {
      for (const l of listeners) l({ data });
    };
    runInNewContext(FETCH_SHIM, {
      window: win,
      Response,
      URL,
      Map,
      Promise,
      acquireVsCodeApi: () => ({
        postMessage: (m: unknown) => {
          panel.send(m);
        },
      }),
    });
    const fetchApi = win.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;

    const open = await fetchApi('/api/open', {
      method: 'POST',
      body: JSON.stringify({ file: 'layers:src/shared/money.ts', line: 1 }),
    });
    expect(open.status).toBe(204);
    expect(fake.state.opened).toEqual([
      { path: join(fixture('layers'), 'src', 'shared', 'money.ts'), line: 1 },
    ]);

    const rescan = await fetchApi('/api/rescan', { method: 'POST' });
    expect(rescan.status).toBe(200);
    expect(((await rescan.json()) as { mode: string }).mode).toBe('live');

    // Abrir de novo reaproveita o mesmo painel.
    await fake.state.commands.get('structcraft.openStructure')?.();
    expect(fake.state.panels).toHaveLength(1);
  });
});
