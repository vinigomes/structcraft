import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import * as vscode from 'vscode';

import type { AnalysisResult } from './analysis.js';
import { handleApi, isApiRequest } from './api.js';
import { webviewHtml } from './webview-html.js';

export interface PanelHost {
  current(folder: vscode.WorkspaceFolder): AnalysisResult | undefined;
  analyze(folder: vscode.WorkspaceFolder): Promise<AnalysisResult>;
}

/** Painel com a interface do StructCraft (matriz, mapa nivelado, achados, simulação), um por pasta. */
export class StructurePanel {
  private static readonly panels = new Map<string, StructurePanel>();
  private static template: string | undefined;

  static show(
    context: vscode.ExtensionContext,
    folder: vscode.WorkspaceFolder,
    result: AnalysisResult,
    host: PanelHost,
  ): StructurePanel {
    const key = folder.uri.toString();
    const existing = StructurePanel.panels.get(key);
    if (existing) {
      existing.panel.reveal();
      return existing;
    }
    const panel = vscode.window.createWebviewPanel(
      'structcraft.structure',
      `StructCraft — ${folder.name}`,
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
    const created = new StructurePanel(context, panel, folder, host);
    created.render(result);
    StructurePanel.panels.set(key, created);
    return created;
  }

  static disposeAll(): void {
    for (const p of [...StructurePanel.panels.values()]) p.panel.dispose();
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly folder: vscode.WorkspaceFolder,
    private readonly host: PanelHost,
  ) {
    panel.onDidDispose(() => StructurePanel.panels.delete(folder.uri.toString()));
    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.onMessage(message);
    });
  }

  private render(result: AnalysisResult): void {
    StructurePanel.template ??= readFileSync(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'app.html').fsPath,
      'utf8',
    );
    this.panel.webview.html = webviewHtml(StructurePanel.template, result.payload, {
      nonce: randomBytes(16).toString('hex'),
      cspSource: this.panel.webview.cspSource,
    });
  }

  private async onMessage(message: unknown): Promise<void> {
    if (!isApiRequest(message)) return;
    const folder = this.folder;
    const response = await handleApi(message, {
      current: () => {
        const r = this.host.current(folder);
        if (!r) throw new Error('Pasta ainda não analisada');
        return r;
      },
      rescan: () => this.host.analyze(folder),
      openFile: async (absPath, line) => {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(absPath));
        const pos = new vscode.Position(Math.max(0, line - 1), 0);
        await vscode.window.showTextDocument(doc, {
          viewColumn: vscode.ViewColumn.One,
          selection: new vscode.Range(pos, pos),
          preview: true,
        });
      },
    });
    await this.panel.webview.postMessage({ type: 'structcraft:response', id: message.id, ...response });
  }
}
