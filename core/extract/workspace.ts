import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { parse as parseYaml } from 'yaml';

import { configSchema, type StructcraftConfig } from '../model/config.js';

export interface RepoRef {
  name: string;
  dir: string;
}

export interface Workspace {
  name: string;
  rootDir: string;
  configPath?: string;
  config: StructcraftConfig;
  repos: RepoRef[];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Carrega o workspace a partir de uma pasta (com ou sem structcraft.yml) ou do próprio arquivo de config. */
export function loadWorkspace(target: string): Workspace {
  const abs = resolve(target);
  if (!existsSync(abs)) throw new ConfigError(`Caminho não encontrado: ${target}`);

  let configPath: string | undefined;
  if (statSync(abs).isFile()) {
    configPath = abs;
  } else {
    for (const name of ['structcraft.yml', 'structcraft.yaml']) {
      if (existsSync(join(abs, name))) {
        configPath = join(abs, name);
        break;
      }
    }
  }

  const rootDir = configPath ? dirname(configPath) : abs;
  const config = configPath ? readConfig(configPath) : {};
  const repos: RepoRef[] = (config.repos ?? [{ path: '.' }]).map((r) => {
    const dir = resolve(rootDir, r.path);
    if (!existsSync(dir)) throw new ConfigError(`Repo não encontrado: ${r.path}`);
    return { name: r.name ?? basename(dir), dir };
  });

  const names = new Set<string>();
  for (const repo of repos) {
    if (names.has(repo.name)) {
      throw new ConfigError(`Nome de repo duplicado: "${repo.name}". Use "name" em structcraft.yml.`);
    }
    names.add(repo.name);
  }

  return {
    name: config.workspace ?? basename(rootDir),
    rootDir,
    ...(configPath ? { configPath } : {}),
    config,
    repos,
  };
}

function readConfig(path: string): StructcraftConfig {
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ConfigError(`structcraft.yml inválido: ${(error as Error).message}`);
  }
  const parsed = configSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`);
    throw new ConfigError(`structcraft.yml inválido: ${issues.join('; ')}`);
  }
  return parsed.data;
}
