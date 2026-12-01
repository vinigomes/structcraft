/**
 * Implementação mínima da API do VS Code, só com o que a extensão usa, para testar
 * extension.ts e panel.ts sem baixar o editor. O vitest troca "vscode" por este arquivo.
 */
import { join } from 'node:path';

type Listener<T> = (e: T) => unknown;

class Emitter<T> {
  private listeners: Listener<T>[] = [];
  event = (listener: Listener<T>) => {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter((l) => l !== listener);
      },
    };
  };
  fire(e: T): void {
    for (const l of this.listeners) l(e);
  }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly fsPath: string,
  ) {}
  static file(path: string): Uri {
    return new Uri('file', path);
  }
  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri(base.scheme, join(base.fsPath, ...parts));
  }
  toString(): string {
    return `${this.scheme}://${this.fsPath}`;
  }
}

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  readonly start: Position;
  readonly end: Position;
  constructor(a: number | Position, b: number | Position, c?: number, d?: number) {
    if (typeof a === 'number' && typeof b === 'number') {
      this.start = new Position(a, b);
      this.end = new Position(c ?? a, d ?? b);
    } else {
      this.start = a as Position;
      this.end = b as Position;
    }
  }
}

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
  Information = 2,
  Hint = 3,
}

export class Diagnostic {
  source?: string;
  code?: string;
  constructor(
    readonly range: Range,
    readonly message: string,
    readonly severity: DiagnosticSeverity,
  ) {}
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

export enum ViewColumn {
  Active = -1,
  Beside = -2,
  One = 1,
}

export interface WorkspaceFolder {
  uri: Uri;
  name: string;
  index: number;
}

// ---- estado observável pelos testes ----

export const state = {
  diagnostics: new Map<string, Diagnostic[]>(),
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  config: {} as Record<string, unknown>,
  folders: [] as WorkspaceFolder[],
  status: { text: '', tooltip: '', visible: false },
  messages: [] as string[],
  opened: [] as { path: string; line: number }[],
  panels: [] as FakePanel[],
  saved: new Emitter<{ uri: Uri; languageId: string }>(),
  configChanged: new Emitter<{ affectsConfiguration: (s: string) => boolean }>(),
};

export function reset(): void {
  state.diagnostics.clear();
  state.commands.clear();
  state.config = {};
  state.folders = [];
  state.status = { text: '', tooltip: '', visible: false };
  state.messages = [];
  state.opened = [];
  state.panels = [];
  state.saved = new Emitter();
  state.configChanged = new Emitter();
}

export class FakePanel {
  title: string;
  iconPath?: Uri;
  disposed = false;
  private readonly received = new Emitter<unknown>();
  private readonly disposedEmitter = new Emitter<undefined>();
  /** Mensagens que a extensão mandou para a interface. */
  readonly posted: unknown[] = [];
  /** Recebe o que a extensão manda (o teste liga isto ao shim da interface). */
  onPost: (message: unknown) => void = () => undefined;
  readonly webview = {
    html: '',
    cspSource: 'vscode-webview://fake',
    onDidReceiveMessage: this.received.event,
    postMessage: (message: unknown) => {
      this.posted.push(message);
      this.onPost(message);
      return Promise.resolve(true);
    },
  };
  constructor(title: string) {
    this.title = title;
  }
  onDidDispose = this.disposedEmitter.event;
  reveal(): void {
    /* nada */
  }
  dispose(): void {
    this.disposed = true;
    this.disposedEmitter.fire(undefined);
  }
  /** Simula a interface mandando uma mensagem para a extensão. */
  send(message: unknown): void {
    this.received.fire(message);
  }
}

const disposable = { dispose: () => undefined };

export const languages = {
  createDiagnosticCollection: () => ({
    set: (uri: Uri, list: Diagnostic[]) => state.diagnostics.set(uri.fsPath, list),
    clear: () => {
      state.diagnostics.clear();
    },
    dispose: () => undefined,
  }),
};

export const window = {
  activeTextEditor: undefined as undefined | { document: { uri: Uri } },
  createOutputChannel: () => ({
    appendLine: (line: string) => state.messages.push(line),
    dispose: () => undefined,
  }),
  createStatusBarItem: () => ({
    name: '',
    command: '',
    get text() {
      return state.status.text;
    },
    set text(v: string) {
      state.status.text = v;
    },
    get tooltip() {
      return state.status.tooltip;
    },
    set tooltip(v: string) {
      state.status.tooltip = v;
    },
    show: () => {
      state.status.visible = true;
    },
    hide: () => {
      state.status.visible = false;
    },
    dispose: () => undefined,
  }),
  withProgress: <T>(_opts: unknown, task: () => Promise<T>) => task(),
  showErrorMessage: (m: string) => {
    state.messages.push(`erro: ${m}`);
    return Promise.resolve(undefined);
  },
  showWarningMessage: (m: string) => {
    state.messages.push(`aviso: ${m}`);
    return Promise.resolve(undefined);
  },
  showWorkspaceFolderPick: () => Promise.resolve(state.folders[0]),
  createWebviewPanel: (_type: string, title: string) => {
    const panel = new FakePanel(title);
    state.panels.push(panel);
    return panel;
  },
  showTextDocument: (doc: { uri: Uri }, opts: { selection: Range }) => {
    state.opened.push({ path: doc.uri.fsPath, line: opts.selection.start.line + 1 });
    return Promise.resolve(undefined);
  },
};

export const workspace = {
  get workspaceFolders() {
    return state.folders;
  },
  getWorkspaceFolder: (uri: Uri) => state.folders.find((f) => uri.fsPath.startsWith(f.uri.fsPath)),
  getConfiguration: () => ({
    get: <T>(key: string, fallback: T): T => (key in state.config ? (state.config[key] as T) : fallback),
  }),
  onDidSaveTextDocument: (l: Listener<{ uri: Uri; languageId: string }>) => state.saved.event(l),
  onDidChangeConfiguration: (l: Listener<{ affectsConfiguration: (s: string) => boolean }>) =>
    state.configChanged.event(l),
  onDidChangeWorkspaceFolders: () => disposable,
  openTextDocument: (uri: Uri) => Promise.resolve({ uri }),
};

export const commands = {
  registerCommand: (name: string, fn: (...args: unknown[]) => unknown) => {
    state.commands.set(name, fn);
    return disposable;
  },
};
