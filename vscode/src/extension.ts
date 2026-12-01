import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import * as vscode from 'vscode';

import type { AnalysisResult } from './analysis.js';
import { summary, summaryOf, toDiagnostics, type DiagnosticOptions, type Level } from './diagnostics.js';
import { StructurePanel } from './panel.js';
import { runInWorker } from './runner.js';

const SOURCE = 'StructCraft';
const SAVE_DEBOUNCE_MS = 1500;
const LANGUAGES = new Set(['typescript', 'typescriptreact', 'javascript', 'javascriptreact']);
const CONFIG_FILES = new Set([
  'structcraft.yml',
  'structcraft.yaml',
  'tsconfig.json',
  'jsconfig.json',
  'package.json',
  '.gitmodules',
]);
const PROJECT_MARKERS = [
  'structcraft.yml',
  'structcraft.yaml',
  'tsconfig.json',
  'jsconfig.json',
  'package.json',
];

const SEVERITY: Record<Level, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
};

interface FolderState {
  folder: vscode.WorkspaceFolder;
  result?: AnalysisResult;
  error?: string;
  running?: Promise<AnalysisResult>;
  /** Outro pedido chegou durante a análise: roda de novo ao terminar. */
  again: boolean;
  timer?: ReturnType<typeof setTimeout>;
  diagnostics: Map<string, vscode.Diagnostic[]>;
}

export class StructCraft implements vscode.Disposable {
  private readonly states = new Map<string, FolderState>();
  private readonly collection = vscode.languages.createDiagnosticCollection('structcraft');
  private readonly output = vscode.window.createOutputChannel(SOURCE);
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  private readonly workerPath: string;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.workerPath = join(context.extensionPath, 'dist', 'worker.js');
    this.status.name = SOURCE;
    this.status.command = 'structcraft.openStructure';
  }

  dispose(): void {
    for (const s of this.states.values()) if (s.timer) clearTimeout(s.timer);
    this.collection.dispose();
    this.output.dispose();
    this.status.dispose();
  }

  current(folder: vscode.WorkspaceFolder): AnalysisResult | undefined {
    return this.states.get(folder.uri.toString())?.result;
  }

  /** Pasta (ou structcraft.yml) analisada para uma pasta do workspace, conforme a configuração. */
  target(folder: vscode.WorkspaceFolder): string {
    const configured = vscode.workspace.getConfiguration('structcraft', folder.uri).get<string>('path', '');
    return resolve(folder.uri.fsPath, configured.trim() || '.');
  }

  /** Só analisa sozinho o que parece um projeto JS/TS (o comando manual sempre analisa). */
  looksLikeProject(folder: vscode.WorkspaceFolder): boolean {
    const target = this.target(folder);
    if (/\.ya?ml$/i.test(target)) return existsSync(target);
    return PROJECT_MARKERS.some((m) => existsSync(join(target, m)));
  }

  private state(folder: vscode.WorkspaceFolder): FolderState {
    const key = folder.uri.toString();
    let s = this.states.get(key);
    if (!s) {
      s = { folder, again: false, diagnostics: new Map() };
      this.states.set(key, s);
    }
    return s;
  }

  analyze(folder: vscode.WorkspaceFolder): Promise<AnalysisResult> {
    const s = this.state(folder);
    if (s.running) {
      s.again = true;
      return s.running;
    }
    const target = this.target(folder);
    this.renderStatus();
    const run = runInWorker(this.workerPath, target)
      .then((result) => {
        s.result = result;
        delete s.error;
        s.diagnostics = this.buildDiagnostics(folder, result);
        this.publish();
        this.log(folder, result);
        return result;
      })
      .catch((error: unknown) => {
        s.error = error instanceof Error ? error.message : String(error);
        this.output.appendLine(`[${folder.name}] Falha na análise: ${s.error}`);
        throw error;
      })
      .finally(() => {
        delete s.running;
        this.renderStatus();
        if (s.again) {
          s.again = false;
          this.analyze(folder).catch(() => undefined);
        }
      });
    s.running = run;
    this.renderStatus();
    return run;
  }

  /** Reanalisa depois de uma pausa (vários saves seguidos viram uma análise só). */
  schedule(folder: vscode.WorkspaceFolder): void {
    const s = this.state(folder);
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      delete s.timer;
      this.analyze(folder).catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
  }

  forget(folder: vscode.WorkspaceFolder): void {
    const key = folder.uri.toString();
    const s = this.states.get(key);
    if (s?.timer) clearTimeout(s.timer);
    this.states.delete(key);
    this.publish();
    this.renderStatus();
  }

  clear(): void {
    for (const s of this.states.values()) s.diagnostics = new Map();
    this.publish();
  }

  /** Recalcula os avisos com a configuração atual (sem reanalisar). */
  refreshDiagnostics(): void {
    for (const s of this.states.values()) {
      if (s.result) s.diagnostics = this.buildDiagnostics(s.folder, s.result);
    }
    this.publish();
  }

  private options(folder: vscode.WorkspaceFolder): DiagnosticOptions {
    const cfg = vscode.workspace.getConfiguration('structcraft', folder.uri);
    return {
      cycles: cfg.get<Level>('severity.cycles', 'warning'),
      rules: cfg.get<Level>('severity.rules', 'warning'),
      extraction: cfg.get<boolean>('showExtractionFindings', true),
    };
  }

  private buildDiagnostics(
    folder: vscode.WorkspaceFolder,
    result: AnalysisResult,
  ): Map<string, vscode.Diagnostic[]> {
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const d of toDiagnostics(result, this.options(folder))) {
      const line = d.line - 1;
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
        d.message,
        SEVERITY[d.level],
      );
      diagnostic.source = SOURCE;
      diagnostic.code = d.code;
      const list = byFile.get(d.file) ?? [];
      list.push(diagnostic);
      byFile.set(d.file, list);
    }
    return byFile;
  }

  private publish(): void {
    const merged = new Map<string, vscode.Diagnostic[]>();
    for (const s of this.states.values()) {
      for (const [file, list] of s.diagnostics) merged.set(file, [...(merged.get(file) ?? []), ...list]);
    }
    this.collection.clear();
    for (const [file, list] of merged) this.collection.set(vscode.Uri.file(file), list);
  }

  private log(folder: vscode.WorkspaceFolder, r: AnalysisResult): void {
    const out = this.output;
    out.appendLine(
      `[${folder.name}] ${String(r.files)} arquivos, ${String(r.edges)} arestas, ${summary(r)} (${String(r.durationMs)} ms)`,
    );
    for (const c of r.cycles) out.appendLine(`  ciclo em ${c.parent}: ${c.members.join(', ')}`);
    for (const v of r.violations) out.appendLine(`  violação: ${v.message}: ${v.from} → ${v.to}`);
    for (const e of r.excess) out.appendLine(`  excesso ${e.excess.toFixed(2)}: ${e.node}`);
    for (const f of r.findings) {
      const where = f.location ? ` (${f.location.file}:${String(f.location.line)})` : '';
      out.appendLine(`  ${f.kind}: ${f.message}${where}`);
    }
    if (r.usingDefaultRules)
      out.appendLine('  Regras de camadas padrão: crie um structcraft.yml para definir as suas.');
  }

  renderStatus(): void {
    const all = [...this.states.values()];
    if (all.length === 0) {
      this.status.hide();
      return;
    }
    const running = all.some((s) => s.running !== undefined);
    const done = all.filter((s) => s.result !== undefined);
    const failed = all.filter((s) => s.error !== undefined);
    const cycles = done.reduce((n, s) => n + (s.result?.cycles.length ?? 0), 0);
    const violations = done.reduce((n, s) => n + (s.result?.violations.length ?? 0), 0);
    const icon = running ? '$(sync~spin)' : failed.length > 0 ? '$(warning)' : '$(type-hierarchy)';
    this.status.text = done.length > 0 ? `${icon} ${summaryOf(cycles, violations)}` : `${icon} ${SOURCE}`;
    const lines = all.map((s) => {
      if (s.error) return `${s.folder.name}: falha na análise — ${s.error}`;
      if (s.result) return `${s.folder.name}: ${summary(s.result)}, ${String(s.result.files)} arquivos`;
      return `${s.folder.name}: analisando…`;
    });
    this.status.tooltip = `${SOURCE}\n${lines.join('\n')}\n\nClique para abrir a matriz de estrutura.`;
    this.status.show();
  }
}

function fileFolders(): vscode.WorkspaceFolder[] {
  return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
}

async function pickFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  const fromEditor = active ? vscode.workspace.getWorkspaceFolder(active) : undefined;
  if (fromEditor && fromEditor.uri.scheme === 'file') return fromEditor;
  const folders = fileFolders();
  if (folders.length <= 1) return folders[0];
  return vscode.window.showWorkspaceFolderPick({ placeHolder: 'Qual pasta analisar?' });
}

function isRelevant(doc: vscode.TextDocument): boolean {
  return LANGUAGES.has(doc.languageId) || CONFIG_FILES.has(basename(doc.uri.fsPath));
}

export function activate(context: vscode.ExtensionContext): StructCraft {
  const sc = new StructCraft(context);
  context.subscriptions.push(sc);
  const config = (folder?: vscode.WorkspaceFolder) =>
    vscode.workspace.getConfiguration('structcraft', folder?.uri);

  const reportFailure = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`StructCraft: ${message}`);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('structcraft.analyze', async () => {
      const folders = fileFolders();
      if (folders.length === 0) {
        void vscode.window.showWarningMessage('StructCraft: abra uma pasta para analisar.');
        return;
      }
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'StructCraft: analisando' },
        () => Promise.all(folders.map((f) => sc.analyze(f).catch(reportFailure))),
      );
    }),
    vscode.commands.registerCommand('structcraft.openStructure', async () => {
      const folder = await pickFolder();
      if (!folder) {
        void vscode.window.showWarningMessage('StructCraft: abra uma pasta para analisar.');
        return;
      }
      try {
        const result =
          sc.current(folder) ??
          (await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `StructCraft: analisando ${folder.name}`,
            },
            () => sc.analyze(folder),
          ));
        StructurePanel.show(context, folder, result, {
          current: (f) => sc.current(f),
          analyze: (f) => sc.analyze(f),
        });
      } catch (error) {
        reportFailure(error);
      }
    }),
    vscode.commands.registerCommand('structcraft.clearDiagnostics', () => {
      sc.clear();
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
      if (!folder || folder.uri.scheme !== 'file' || !isRelevant(doc)) return;
      if (!config(folder).get<boolean>('analyzeOnSave', true)) return;
      if (!sc.current(folder) && !sc.looksLikeProject(folder)) return;
      sc.schedule(folder);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('structcraft')) return;
      if (e.affectsConfiguration('structcraft.path')) {
        for (const f of fileFolders()) if (sc.current(f)) sc.analyze(f).catch(() => undefined);
      } else {
        sc.refreshDiagnostics();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      for (const f of e.removed) sc.forget(f);
      for (const f of e.added) {
        if (
          f.uri.scheme === 'file' &&
          config(f).get<boolean>('analyzeOnOpen', true) &&
          sc.looksLikeProject(f)
        )
          sc.analyze(f).catch(() => undefined);
      }
    }),
    {
      dispose: () => {
        StructurePanel.disposeAll();
      },
    },
  );

  for (const f of fileFolders()) {
    if (config(f).get<boolean>('analyzeOnOpen', true) && sc.looksLikeProject(f))
      sc.analyze(f).catch(() => undefined);
  }
  return sc;
}

export function deactivate(): void {
  // Os recursos são liberados pelas subscriptions do contexto.
}
