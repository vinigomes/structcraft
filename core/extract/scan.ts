import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Node, Project, SyntaxKind, ts, type SourceFile } from 'ts-morph';

import { angularExtractor } from '../frameworks/angular.js';
import { modularExtractor } from '../frameworks/modular.js';
import type { ExtractContext, FrameworkExtractor, RawEdge } from '../frameworks/types.js';
import { matchAny } from '../analysis/glob.js';
import type { StructcraftConfig } from '../model/config.js';
import {
  ROOT_ID,
  type EdgeKind,
  type Finding,
  type Model,
  type ModelEdge,
  type ModelNode,
} from '../model/types.js';
import { containsCredentialUrl, redactUrl } from '../security/redact.js';
import { isInside, ModuleResolver, toRepoPath, type Resolution } from './resolver.js';
import { SymbolIndex } from './symbols.js';
import { loadWorkspace, type RepoRef, type Workspace } from './workspace.js';

export const EXTERNAL_ID = '@external';

const EXTRACTORS: FrameworkExtractor[] = [modularExtractor, angularExtractor];
const DEFAULT_EXCLUDES = ['**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**', '**/*.d.ts'];
const SOURCE_GLOB = '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

export interface ScanResult {
  model: Model;
  workspace: Workspace;
  /** Nome do repo → pasta absoluta (fora do modelo, que não guarda caminhos da máquina). */
  roots: Record<string, string>;
}

interface RepoState {
  ref: RepoRef;
  project: Project;
  resolver: ModuleResolver;
  symbols: SymbolIndex;
  files: SourceFile[];
  submodules: string[];
  packageName?: string;
  entryFile?: string;
}

export function scanWorkspace(target: string): ScanResult {
  const workspace = loadWorkspace(target);
  return new Scanner(workspace).run();
}

class Scanner {
  private readonly config: StructcraftConfig;
  private readonly nodes = new Map<string, ModelNode>();
  private readonly edges = new Map<string, ModelEdge>();
  private readonly findings: Finding[] = [];
  private readonly repos: RepoState[] = [];
  private readonly followBarrels: boolean;
  private readonly submoduleMode: 'resolve' | 'boundary' | 'ignore';

  constructor(private readonly workspace: Workspace) {
    this.config = workspace.config;
    this.followBarrels = this.config.analysis?.followBarrels ?? true;
    this.submoduleMode = this.config.submodules ?? 'resolve';
  }

  run(): ScanResult {
    this.addNode({ id: ROOT_ID, kind: 'workspace', name: this.workspace.name });
    for (const ref of this.workspace.repos) this.repos.push(this.prepareRepo(ref));
    for (const repo of this.repos) this.extractRepo(repo);

    const model: Model = {
      schemaVersion: 1,
      workspace: this.workspace.name,
      nodes: [...this.nodes.values()].sort((a, b) => cmp(a.id, b.id)),
      edges: [...this.edges.values()]
        .map((e) => ({ ...e, locations: dedupeLocations(e.locations) }))
        .sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to) || cmp(a.kind, b.kind)),
      findings: this.findings.sort(
        (a, b) =>
          cmp(a.kind, b.kind) ||
          cmp(a.location?.file ?? '', b.location?.file ?? '') ||
          (a.location?.line ?? 0) - (b.location?.line ?? 0) ||
          cmp(a.message, b.message),
      ),
    };
    const roots = Object.fromEntries(this.workspace.repos.map((r) => [r.name, r.dir]));
    return { model, workspace: this.workspace, roots };
  }

  // ---------- preparação ----------

  private prepareRepo(ref: RepoRef): RepoState {
    const tsconfig = join(ref.dir, 'tsconfig.json');
    const project = existsSync(tsconfig)
      ? new Project({
          tsConfigFilePath: tsconfig,
          skipFileDependencyResolution: true,
          skipLoadingLibFiles: true,
        })
      : new Project({
          compilerOptions: {
            allowJs: true,
            module: ts.ModuleKind.ESNext,
            moduleResolution: ts.ModuleResolutionKind.Bundler,
          },
          skipFileDependencyResolution: true,
          skipLoadingLibFiles: true,
        });
    if (!existsSync(tsconfig)) {
      project.addSourceFilesAtPaths([join(ref.dir, SOURCE_GLOB), `!${join(ref.dir, '**/node_modules/**')}`]);
    }

    const pkg = readJson(join(ref.dir, 'package.json'));
    const moduleAliases = Object.fromEntries(
      Object.entries(asStringRecord(pkg?.['_moduleAliases'])).map(([k, v]) => [k, resolve(ref.dir, v)]),
    );
    const resolver = new ModuleResolver({
      repoDir: ref.dir,
      compilerOptions: project.getCompilerOptions(),
      moduleAliases,
    });
    const submodules = this.readSubmodules(ref);
    const excludes = [...DEFAULT_EXCLUDES, ...(this.config.exclude ?? [])];

    const files = project
      .getSourceFiles()
      .filter((sf) => {
        const abs = sf.getFilePath();
        if (!isInside(ref.dir, abs)) return false;
        const rel = toRepoPath(ref.dir, abs);
        if (matchAny(rel, excludes)) return false;
        if (this.submoduleMode !== 'resolve' && submodules.some((s) => rel.startsWith(`${s}/`))) return false;
        return true;
      })
      .sort((a, b) => cmp(a.getFilePath(), b.getFilePath()));

    this.checkAliases(ref, project.getCompilerOptions(), pkg);
    this.checkCredentials(ref);

    const state: RepoState = {
      ref,
      project,
      resolver,
      symbols: new SymbolIndex(project, resolver),
      files,
      submodules,
    };
    const name = pkg?.['name'];
    if (typeof name === 'string') state.packageName = name;
    const entry = this.findEntry(ref.dir, pkg);
    if (entry) state.entryFile = entry;
    return state;
  }

  private readSubmodules(ref: RepoRef): string[] {
    const file = join(ref.dir, '.gitmodules');
    if (!existsSync(file)) return [];
    const paths: string[] = [];
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*path\s*=\s*(.+?)\s*$/.exec(line);
      if (m?.[1]) paths.push(m[1].replace(/\\/g, '/').replace(/\/$/, ''));
    }
    for (const p of paths) {
      const dir = join(ref.dir, p);
      if (!existsSync(dir) || readdirSync(dir).length === 0) {
        this.findings.push({
          kind: 'unresolved-import',
          severity: 'warning',
          message: `Submodule "${p}" não inicializado (rode git submodule update --init); imports para ele não serão resolvidos`,
          node: `${ref.name}:${p}`,
        });
      }
    }
    return paths.sort();
  }

  private findEntry(dir: string, pkg: Record<string, unknown> | undefined): string | undefined {
    const candidates = [
      pkg?.['types'],
      pkg?.['main'],
      'src/index.ts',
      'index.ts',
      'src/index.js',
      'index.js',
    ];
    for (const c of candidates) {
      if (typeof c !== 'string') continue;
      for (const variant of [
        c,
        c.replace(/\.js$/, '.ts'),
        c.replace(/^dist\//, 'src/').replace(/\.(d\.ts|js)$/, '.ts'),
      ]) {
        const abs = resolve(dir, variant);
        if (existsSync(abs)) return abs;
      }
    }
    return undefined;
  }

  // ---------- extração ----------

  private extractRepo(repo: RepoState): void {
    const repoId = repo.ref.name;
    this.addNode({ id: repoId, kind: 'repo', name: repoId, parent: ROOT_ID });
    for (const s of repo.submodules) {
      if (this.submoduleMode === 'ignore') continue;
      this.ensureFolder(repo, s);
    }

    for (const sf of repo.files) {
      const fromId = this.ensureFile(repo, sf.getFilePath(), sf.getFullText());
      this.collectParseErrors(sf, fromId);
      for (const raw of this.extractFile(repo, sf)) this.addRawEdge(repo, fromId, raw);
    }
  }

  private extractFile(repo: RepoState, sf: SourceFile): RawEdge[] {
    const claimed = new Set<Node>();
    const ctx: ExtractContext = {
      symbols: repo.symbols,
      resolve: (from, spec) => repo.resolver.resolve(from, spec),
      claimNode: (node) => claimed.add(node),
    };
    const edges: RawEdge[] = [];
    for (const extractor of EXTRACTORS) {
      if (extractor.detect(sf, ctx)) edges.push(...extractor.extract(sf, ctx));
    }
    edges.push(
      ...this.importEdges(repo, sf),
      ...this.callEdges(repo, sf, claimed),
      ...this.heritageEdges(repo, sf),
    );
    return edges;
  }

  private importEdges(repo: RepoState, sf: SourceFile): RawEdge[] {
    const from = sf.getFilePath();
    const edges: RawEdge[] = [];
    const push = (target: Resolution, kind: EdgeKind, line: number) =>
      edges.push({ fromFile: from, target, kind, line });

    for (const decl of sf.getImportDeclarations()) {
      const spec = decl.getModuleSpecifierValue();
      const line = decl.getStartLineNumber();
      let target = this.resolveOrReport(repo, from, spec, line);
      if (!target) continue;
      let symbols = repo.symbols;
      if (target.kind === 'package') {
        const pkgName = target.name;
        const internal = this.repos.find((r) => r.packageName === pkgName && r.entryFile);
        if (internal?.entryFile) {
          target = { kind: 'file', path: internal.entryFile };
          symbols = internal.symbols;
        }
      }
      const declTypeOnly = decl.isTypeOnly();
      const named = decl.getNamedImports();
      const hasValueBinding =
        decl.getDefaultImport() !== undefined || decl.getNamespaceImport() !== undefined;

      if (target.kind !== 'file' || !this.followBarrels || named.length === 0) {
        const allTypeOnly =
          declTypeOnly || (!hasValueBinding && named.length > 0 && named.every((n) => n.isTypeOnly()));
        push(target, allTypeOnly ? 'type-only' : 'import', line);
        continue;
      }
      if (hasValueBinding) push(target, declTypeOnly ? 'type-only' : 'import', line);
      for (const n of named) {
        const declaring = symbols.followExport(target.path, n.getName(), 0);
        push(
          { kind: 'file', path: declaring },
          declTypeOnly || n.isTypeOnly() ? 'type-only' : 'import',
          line,
        );
      }
    }

    for (const decl of sf.getExportDeclarations()) {
      const spec = decl.getModuleSpecifierValue();
      if (!spec) continue;
      const line = decl.getStartLineNumber();
      const target = this.resolveOrReport(repo, from, spec, line);
      if (target) push(target, decl.isTypeOnly() ? 'type-only' : 're-export', line);
    }

    for (const decl of sf.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration)) {
      const ref = decl.getModuleReference();
      if (!Node.isExternalModuleReference(ref)) continue;
      const expr = ref.getExpression();
      if (!expr || !Node.isStringLiteral(expr)) continue;
      const target = this.resolveOrReport(repo, from, expr.getLiteralValue(), decl.getStartLineNumber());
      if (target) push(target, 'require', decl.getStartLineNumber());
    }
    return edges;
  }

  private callEdges(repo: RepoState, sf: SourceFile, claimed: Set<Node>): RawEdge[] {
    const from = sf.getFilePath();
    const edges: RawEdge[] = [];
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (claimed.has(call)) continue;
      const callee = call.getExpression();
      const isImport = callee.getKind() === SyntaxKind.ImportKeyword;
      const isRequire = Node.isIdentifier(callee) && callee.getText() === 'require';
      if (!isImport && !isRequire) continue;
      const arg = call.getArguments()[0];
      if (!arg || !(Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))) continue;
      const line = call.getStartLineNumber();
      const target = this.resolveOrReport(repo, from, arg.getLiteralValue(), line);
      if (target) edges.push({ fromFile: from, target, kind: isImport ? 'dynamic-import' : 'require', line });
    }
    return edges;
  }

  private heritageEdges(repo: RepoState, sf: SourceFile): RawEdge[] {
    const from = sf.getFilePath();
    const edges: RawEdge[] = [];
    const add = (expr: Node, kind: EdgeKind) => {
      let root: Node = expr;
      while (Node.isPropertyAccessExpression(root)) root = root.getExpression();
      if (!Node.isIdentifier(root)) return;
      const target = repo.symbols.resolveIdentifier(sf, root.getText(), this.followBarrels);
      if (target && target.kind !== 'unresolved')
        edges.push({ fromFile: from, target, kind, line: expr.getStartLineNumber() });
    };
    for (const cls of sf.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
      const ext = cls.getExtends();
      if (ext) add(ext.getExpression(), 'extends');
      for (const impl of cls.getImplements()) add(impl.getExpression(), 'implements');
    }
    for (const itf of sf.getInterfaces()) {
      for (const ext of itf.getExtends()) add(ext.getExpression(), 'extends');
    }
    return edges;
  }

  private resolveOrReport(repo: RepoState, from: string, spec: string, line: number): Resolution | undefined {
    const target = repo.resolver.resolve(from, spec);
    if (target.kind !== 'unresolved') return target;
    const rel = toRepoPath(repo.ref.dir, from);
    if (this.submoduleMode !== 'resolve' || !this.isUnderMissingSubmodule(repo, spec)) {
      this.findings.push({
        kind: 'unresolved-import',
        severity: 'warning',
        message: `Import não resolvido: '${redactUrl(spec)}'`,
        location: { file: `${repo.ref.name}:${rel}`, line },
      });
    }
    return undefined;
  }

  /** Imports de submodule não inicializado já foram reportados uma vez; não repetir por arquivo. */
  private isUnderMissingSubmodule(repo: RepoState, spec: string): boolean {
    return repo.submodules.some((s) => {
      const dir = join(repo.ref.dir, s);
      const missing = !existsSync(dir) || readdirSync(dir).length === 0;
      const last = s.split('/').pop() ?? s;
      return (
        missing && (spec.includes(`/${last}/`) || spec.startsWith(`@${last}`) || spec.endsWith(`/${last}`))
      );
    });
  }

  private addRawEdge(repo: RepoState, fromId: string, raw: RawEdge): void {
    const toId = this.targetId(repo, raw.target);
    if (!toId || toId === fromId) return;
    const key = `${fromId}\u0000${toId}\u0000${raw.kind}`;
    const location = { file: fromId, line: raw.line };
    const existing = this.edges.get(key);
    if (existing) {
      existing.weight++;
      existing.locations.push(location);
    } else {
      this.edges.set(key, { from: fromId, to: toId, kind: raw.kind, weight: 1, locations: [location] });
    }
  }

  private targetId(repo: RepoState, target: Resolution): string | undefined {
    if (target.kind === 'unresolved') return undefined;
    if (target.kind === 'package') return this.packageTarget(target.name);

    const owner = this.repos.find((r) => isInside(r.ref.dir, target.path)) ?? repo;
    const rel = toRepoPath(owner.ref.dir, target.path);
    if (rel.split('/').includes('node_modules')) return undefined;
    const submodule = owner.submodules.find((s) => rel.startsWith(`${s}/`));
    if (submodule && this.submoduleMode === 'ignore') return undefined;
    if (submodule && this.submoduleMode === 'boundary') return this.ensureFolder(owner, submodule);
    return this.ensureFile(owner, target.path);
  }

  private packageTarget(name: string): string {
    const internalRepo = this.repos.find((r) => r.packageName === name);
    if (internalRepo?.entryFile) return this.ensureFile(internalRepo, internalRepo.entryFile);
    const id = `npm:${name}`;
    if (!this.nodes.has(EXTERNAL_ID)) {
      this.addNode({ id: EXTERNAL_ID, kind: 'folder', name: 'externos', parent: ROOT_ID, external: true });
    }
    const internal = matchAny(name, this.config.internalPackages ?? []);
    this.addNode({
      id,
      kind: 'package',
      name,
      parent: EXTERNAL_ID,
      external: true,
      origin: internal ? 'internal-package' : 'third-party',
    });
    return id;
  }

  // ---------- nós ----------

  private ensureFile(repo: RepoState, absPath: string, text?: string): string {
    const rel = toRepoPath(repo.ref.dir, absPath);
    const id = `${repo.ref.name}:${rel}`;
    if (this.nodes.has(id)) return id;
    const content = text ?? safeRead(absPath);
    const parent = rel.includes('/')
      ? this.ensureFolder(repo, rel.slice(0, rel.lastIndexOf('/')))
      : repo.ref.name;
    const inSubmodule = repo.submodules.some((s) => rel.startsWith(`${s}/`));
    this.addNode({
      id,
      kind: 'file',
      name: rel.slice(rel.lastIndexOf('/') + 1),
      parent,
      origin: inSubmodule ? 'submodule' : 'local',
      loc: countLoc(content),
    });
    return id;
  }

  private ensureFolder(repo: RepoState, relDir: string): string {
    const id = `${repo.ref.name}:${relDir}`;
    if (this.nodes.has(id)) return id;
    const parent = relDir.includes('/')
      ? this.ensureFolder(repo, relDir.slice(0, relDir.lastIndexOf('/')))
      : repo.ref.name;
    const isSubmodule = repo.submodules.includes(relDir);
    const inSubmodule = repo.submodules.some((s) => relDir.startsWith(`${s}/`));
    this.addNode({
      id,
      kind: isSubmodule ? 'submodule' : 'folder',
      name: relDir.slice(relDir.lastIndexOf('/') + 1),
      parent,
      origin: isSubmodule || inSubmodule ? 'submodule' : 'local',
    });
    return id;
  }

  private addNode(node: ModelNode): void {
    if (!this.nodes.has(node.id)) this.nodes.set(node.id, node);
  }

  // ---------- achados ----------

  private collectParseErrors(sf: SourceFile, fileId: string): void {
    const diagnostics =
      (sf.compilerNode as { parseDiagnostics?: readonly ts.DiagnosticWithLocation[] }).parseDiagnostics ?? [];
    for (const d of diagnostics.slice(0, 5)) {
      const line = sf.getLineAndColumnAtPos(d.start).line;
      this.findings.push({
        kind: 'parse-error',
        severity: 'error',
        message: `Erro de sintaxe: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
        location: { file: fileId, line },
      });
    }
  }

  private checkAliases(
    ref: RepoRef,
    options: ts.CompilerOptions,
    pkg: Record<string, unknown> | undefined,
  ): void {
    const moduleAliases = asStringRecord(pkg?.['_moduleAliases']);
    const pathKeys = new Set(Object.keys(options.paths ?? {}).map((k) => k.replace(/\/\*$/, '')));
    const aliasKeys = new Set(Object.keys(moduleAliases));
    if (aliasKeys.size === 0 || pathKeys.size === 0) return;
    for (const key of [...aliasKeys].sort()) {
      if (!pathKeys.has(key)) {
        this.findings.push({
          kind: 'alias-mismatch',
          severity: 'warning',
          message: `Alias "${key}" existe em _moduleAliases (package.json) mas não em compilerOptions.paths (tsconfig.json): funciona em runtime, mas o TypeScript não resolve`,
          node: ref.name,
        });
      }
    }
    for (const key of [...pathKeys].sort()) {
      if (!aliasKeys.has(key)) {
        this.findings.push({
          kind: 'alias-mismatch',
          severity: 'warning',
          message: `Alias "${key}" existe em compilerOptions.paths (tsconfig.json) mas não em _moduleAliases (package.json): compila, mas pode falhar em runtime`,
          node: ref.name,
        });
      }
    }
  }

  private checkCredentials(ref: RepoRef): void {
    for (const name of ['.gitmodules', '.npmrc', 'package.json']) {
      const path = join(ref.dir, name);
      if (!existsSync(path)) continue;
      readFileSync(path, 'utf8')
        .split(/\r?\n/)
        .forEach((line, index) => {
          if (!containsCredentialUrl(line)) return;
          this.findings.push({
            kind: 'credential-in-config',
            severity: 'error',
            message: `URL com credencial embutida em ${name}: revogue o token e use variável de ambiente ou deploy token`,
            location: { file: `${ref.name}:${name}`, line: index + 1 },
          });
        });
    }
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function dedupeLocations(locations: { file: string; line: number }[]) {
  const seen = new Set<string>();
  return locations
    .filter((l) => {
      const key = `${l.file}:${l.line}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => cmp(a.file, b.file) || a.line - b.line);
}

function countLoc(text: string): number {
  let count = 0;
  for (const line of text.split('\n')) if (line.trim() !== '') count++;
  return count;
}

function safeRead(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function readJson(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
}
