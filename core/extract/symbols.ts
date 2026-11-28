import { Node, type Project, type SourceFile } from 'ts-morph';

import type { ModuleResolver, Resolution } from './resolver.js';

export interface ImportBinding {
  specifier: string;
  /** Nome exportado no módulo de origem; "default" ou "*" (namespace). */
  imported: string;
  typeOnly: boolean;
}

/**
 * Resolução sintática de símbolos (sem type checker): segue imports locais e re-exports
 * de barris (`export * from`, `export { x } from`) até o arquivo que declara o símbolo.
 * Rápido e suficiente para decorators, heranças e imports nomeados.
 */
export class SymbolIndex {
  private readonly bindingCache = new Map<string, Map<string, ImportBinding>>();
  private readonly declCache = new Map<string, Set<string>>();

  constructor(
    private readonly project: Project,
    private readonly resolver: ModuleResolver,
  ) {}

  bindings(sf: SourceFile): Map<string, ImportBinding> {
    const key = sf.getFilePath();
    const cached = this.bindingCache.get(key);
    if (cached) return cached;
    const map = new Map<string, ImportBinding>();
    for (const decl of sf.getImportDeclarations()) {
      const specifier = decl.getModuleSpecifierValue();
      const declTypeOnly = decl.isTypeOnly();
      const def = decl.getDefaultImport();
      if (def) map.set(def.getText(), { specifier, imported: 'default', typeOnly: declTypeOnly });
      const ns = decl.getNamespaceImport();
      if (ns) map.set(ns.getText(), { specifier, imported: '*', typeOnly: declTypeOnly });
      for (const named of decl.getNamedImports()) {
        const local = named.getAliasNode()?.getText() ?? named.getName();
        map.set(local, {
          specifier,
          imported: named.getName(),
          typeOnly: declTypeOnly || named.isTypeOnly(),
        });
      }
    }
    this.bindingCache.set(key, map);
    return map;
  }

  /** Nomes declarados no topo do arquivo (classes, funções, variáveis, enums, interfaces, types). */
  declaredNames(sf: SourceFile): Set<string> {
    const key = sf.getFilePath();
    const cached = this.declCache.get(key);
    if (cached) return cached;
    const names = new Set<string>();
    for (const c of sf.getClasses()) {
      const n = c.getName();
      if (n) names.add(n);
    }
    for (const f of sf.getFunctions()) {
      const n = f.getName();
      if (n) names.add(n);
    }
    for (const v of sf.getVariableDeclarations()) names.add(v.getName());
    for (const e of sf.getEnums()) names.add(e.getName());
    for (const i of sf.getInterfaces()) names.add(i.getName());
    for (const t of sf.getTypeAliases()) names.add(t.getName());
    for (const m of sf.getModules()) names.add(m.getName());
    this.declCache.set(key, names);
    return names;
  }

  private sourceFile(path: string): SourceFile | undefined {
    return this.project.getSourceFile(path) ?? this.project.addSourceFileAtPathIfExists(path);
  }

  /**
   * Resolve um identificador usado em `sf` para onde ele é declarado.
   * Retorna undefined quando é declarado no próprio arquivo (ou é global).
   */
  resolveIdentifier(sf: SourceFile, name: string, followBarrels = true): Resolution | undefined {
    const binding = this.bindings(sf).get(name);
    if (!binding) return undefined;
    const target = this.resolver.resolve(sf.getFilePath(), binding.specifier);
    if (target.kind !== 'file' || !followBarrels) return target;
    if (binding.imported === '*' || binding.imported === 'default') return target;
    return { kind: 'file', path: this.followExport(target.path, binding.imported, 0) };
  }

  /** Segue re-exports até o arquivo que declara `name`. Sem saída: devolve o próprio arquivo. */
  followExport(filePath: string, name: string, depth: number, seen = new Set<string>()): string {
    if (depth > 12 || seen.has(`${filePath}#${name}`)) return filePath;
    seen.add(`${filePath}#${name}`);
    const sf = this.sourceFile(filePath);
    if (!sf) return filePath;
    if (this.declaredNames(sf).has(name)) return filePath;

    for (const exp of sf.getExportDeclarations()) {
      const specifier = exp.getModuleSpecifierValue();
      const named = exp.getNamedExports();
      if (named.length > 0) {
        for (const ne of named) {
          const exportedAs = ne.getAliasNode()?.getText() ?? ne.getName();
          if (exportedAs !== name) continue;
          if (specifier) {
            const target = this.resolver.resolve(filePath, specifier);
            return target.kind === 'file'
              ? this.followExport(target.path, ne.getName(), depth + 1, seen)
              : filePath;
          }
          const local = this.resolveIdentifier(sf, ne.getName());
          return local?.kind === 'file' ? local.path : filePath;
        }
      } else if (specifier && !exp.getNamespaceExport()) {
        // export * from './x'
        const target = this.resolver.resolve(filePath, specifier);
        if (target.kind !== 'file') continue;
        const found = this.followExport(target.path, name, depth + 1, seen);
        if (found !== target.path || this.exportsName(target.path, name)) return found;
      }
    }
    return filePath;
  }

  private exportsName(filePath: string, name: string): boolean {
    const sf = this.sourceFile(filePath);
    return sf ? this.declaredNames(sf).has(name) : false;
  }
}

/** Coleta identificadores relevantes de uma expressão de configuração (arrays, objetos, chamadas). */
export function collectIdentifiers(node: Node | undefined, out: Node[] = []): Node[] {
  if (!node) return out;
  if (Node.isIdentifier(node)) {
    out.push(node);
  } else if (Node.isArrayLiteralExpression(node)) {
    for (const el of node.getElements()) collectIdentifiers(el, out);
  } else if (Node.isSpreadElement(node)) {
    collectIdentifiers(node.getExpression(), out);
  } else if (Node.isObjectLiteralExpression(node)) {
    for (const prop of node.getProperties()) {
      if (Node.isPropertyAssignment(prop)) collectIdentifiers(prop.getInitializer(), out);
      else if (Node.isShorthandPropertyAssignment(prop)) out.push(prop.getNameNode());
    }
  } else if (Node.isCallExpression(node)) {
    const callee = node.getExpression();
    // forwardRef(() => X) e afins: olha dentro dos argumentos; Foo() conta o próprio Foo.
    if (Node.isIdentifier(callee)) out.push(callee);
    else if (Node.isPropertyAccessExpression(callee)) out.push(rootIdentifier(callee));
    for (const arg of node.getArguments()) collectIdentifiers(arg, out);
  } else if (Node.isArrowFunction(node)) {
    const body = node.getBody();
    if (!Node.isBlock(body)) collectIdentifiers(body, out);
  } else if (Node.isPropertyAccessExpression(node)) {
    out.push(rootIdentifier(node));
  } else if (Node.isAsExpression(node) || Node.isParenthesizedExpression(node)) {
    collectIdentifiers(node.getExpression(), out);
  }
  return out;
}

function rootIdentifier(node: Node): Node {
  let current: Node = node;
  while (Node.isPropertyAccessExpression(current)) current = current.getExpression();
  return current;
}
