import { builtinModules } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path';

import { ts } from 'ts-morph';

export type Resolution =
  { kind: 'file'; path: string } | { kind: 'package'; name: string } | { kind: 'unresolved' };

export interface ResolverOptions {
  repoDir: string;
  compilerOptions: ts.CompilerOptions;
  /** _moduleAliases do package.json, já com caminhos absolutos. */
  moduleAliases: Record<string, string>;
}

const BUILTINS = new Set(builtinModules);

/** Converte caminho absoluto em relativo ao repo, sempre com "/". */
export function toRepoPath(repoDir: string, absPath: string): string {
  return relative(repoDir, absPath).split(sep).join('/');
}

export function isInside(dir: string, absPath: string): boolean {
  const rel = relative(dir, absPath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export function packageNameOf(specifier: string): string {
  if (specifier.startsWith('node:')) return specifier;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
  return BUILTINS.has(name) ? `node:${name}` : name;
}

/**
 * Resolve especificadores de módulo na ordem: TypeScript (relativo, baseUrl, paths) →
 * module-alias (_moduleAliases) → pacote. Resultados em cache por (diretório, especificador).
 */
export class ModuleResolver {
  private readonly cache = new Map<string, Resolution>();
  private readonly aliasKeys: string[];
  private readonly host: ts.ModuleResolutionHost = ts.sys;

  constructor(private readonly options: ResolverOptions) {
    this.aliasKeys = Object.keys(options.moduleAliases).sort((a, b) => b.length - a.length);
  }

  resolve(fromFile: string, specifier: string): Resolution {
    const key = `${dirname(fromFile)}\u0000${specifier}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const result = this.resolveUncached(fromFile, specifier);
    this.cache.set(key, result);
    return result;
  }

  private resolveUncached(fromFile: string, specifier: string): Resolution {
    const isRelative = specifier.startsWith('.') || isAbsolute(specifier);

    const viaTs = this.resolveWithTs(fromFile, specifier);
    if (viaTs) return viaTs;
    if (isRelative) return { kind: 'unresolved' };

    for (const alias of this.aliasKeys) {
      if (specifier === alias || specifier.startsWith(`${alias}/`)) {
        const target = this.options.moduleAliases[alias] ?? '';
        const rest = specifier.slice(alias.length);
        const absolute = rest ? join(target, rest) : target;
        const viaAlias = this.resolveWithTs(fromFile, absolute);
        return viaAlias ?? { kind: 'unresolved' };
      }
    }

    if (this.looksLikeLocalAlias(specifier)) return { kind: 'unresolved' };
    return { kind: 'package', name: packageNameOf(specifier) };
  }

  private resolveWithTs(fromFile: string, specifier: string): Resolution | undefined {
    const { resolvedModule } = ts.resolveModuleName(
      specifier,
      fromFile,
      this.options.compilerOptions,
      this.host,
    );
    if (!resolvedModule) return undefined;
    const file = resolvePath(resolvedModule.resolvedFileName);
    // O próprio repo pode estar dentro de um node_modules: só conta o trecho abaixo do repo.
    const insideRepo = isInside(this.options.repoDir, file);
    const viaNodeModules = insideRepo
      ? relative(this.options.repoDir, file).split(sep).includes('node_modules')
      : resolvedModule.isExternalLibraryImport === true || file.includes(`${sep}node_modules${sep}`);
    if (viaNodeModules) {
      return specifier.startsWith('.') || isAbsolute(specifier)
        ? undefined
        : { kind: 'package', name: packageNameOf(specifier) };
    }
    if (!isInside(this.options.repoDir, file)) return undefined;
    return { kind: 'file', path: file };
  }

  /** Um especificador que casa com um alias do tsconfig mas não resolveu é import quebrado, não pacote. */
  private looksLikeLocalAlias(specifier: string): boolean {
    const paths = this.options.compilerOptions.paths ?? {};
    return Object.keys(paths).some((pattern) => {
      const prefix = pattern.endsWith('/*') ? pattern.slice(0, -1) : pattern;
      return pattern.endsWith('/*') ? specifier.startsWith(prefix) : specifier === pattern;
    });
  }
}
