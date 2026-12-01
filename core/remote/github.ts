import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { scanWorkspace } from '../extract/scan.js';
import { loadWorkspace } from '../extract/workspace.js';
import type { StructcraftConfig } from '../model/config.js';
import type { Model } from '../model/types.js';
import { stableStringify } from '../serialize.js';

const run = promisify(execFile);

/**
 * Análise de repositórios PÚBLICOS do GitHub para o modo online (`structcraft serve`).
 * Só aceita github.com/<dono>/<repo>; nunca caminhos locais. O código é só lido (nunca executado).
 */

export interface RepoRef {
  owner: string;
  repo: string;
  /** Branch ou tag; undefined = branch padrão. */
  ref?: string;
}

export interface Analysis {
  key: string;
  ref: RepoRef;
  sha: string;
  /** Pasta do clone (nome = repo, para os IDs ficarem "<repo>:<caminho>"). */
  dir: string;
  modelPath: string;
  model: Model;
  config: StructcraftConfig;
  files: number;
  analyzedAt: number;
}

export class RemoteError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'RemoteError';
  }
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9_./-]{1,200}$/;

/** Aceita "dono/repo", "https://github.com/dono/repo(.git)" e ".../tree/<ref>". */
export function parseRepo(input: string): RepoRef {
  const text = input.trim().replace(/\/+$/, '');
  const short = /^([^/\s]+)\/([^/\s]+)$/.exec(text);
  const url =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:\/tree\/([^\s#?]+))?(?:[#?].*)?$/i.exec(
      text,
    );
  const m = url ?? short;
  if (!m?.[1] || !m[2])
    throw new RemoteError('Informe um repositório público do GitHub, por exemplo "expressjs/express".', 400);
  const owner = m[1];
  const repo = m[2].replace(/\.git$/, '');
  const ref = url?.[3];
  if (!NAME.test(owner) || !NAME.test(repo) || owner.startsWith('.') || repo.startsWith('.')) {
    throw new RemoteError('Nome de repositório inválido.', 400);
  }
  if (ref !== undefined && (!REF.test(ref) || ref.includes('..')))
    throw new RemoteError('Branch ou tag inválida.', 400);
  return ref ? { owner, repo, ref } : { owner, repo };
}

export function repoSlug(ref: RepoRef): string {
  return `${ref.owner}/${ref.repo}${ref.ref ? `@${ref.ref}` : ''}`;
}

export interface RemoteLimits {
  /** Máximo de arquivos de código (ts/js) analisados. */
  maxFiles: number;
  /** Tamanho máximo do checkout, em MB (sem .git). */
  maxMegabytes: number;
  cloneTimeoutMs: number;
  /** Análises guardadas em cache (LRU). */
  cacheSize: number;
  /** Tempo de vida do cache por repo. */
  cacheTtlMs: number;
}

export const DEFAULT_LIMITS: RemoteLimits = {
  maxFiles: Number(process.env['STRUCTCRAFT_MAX_FILES'] ?? 4000),
  maxMegabytes: Number(process.env['STRUCTCRAFT_MAX_MB'] ?? 120),
  cloneTimeoutMs: Number(process.env['STRUCTCRAFT_CLONE_TIMEOUT_MS'] ?? 90_000),
  cacheSize: Number(process.env['STRUCTCRAFT_CACHE_SIZE'] ?? 6),
  cacheTtlMs: Number(process.env['STRUCTCRAFT_CACHE_TTL_MS'] ?? 30 * 60_000),
};

const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: 'echo',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
/** Configurações de segurança do git: links simbólicos viram arquivos comuns, sem hooks, sem protocolos locais. */
function gitSafety(allowLocal: boolean): string[] {
  const settings = ['core.symlinks=false', 'protocol.ext.allow=never', 'core.hooksPath=/dev/null'];
  if (!allowLocal) settings.push('protocol.file.allow=never');
  return settings.flatMap((s) => ['-c', s]);
}

/**
 * Faz clone raso, aplica limites e analisa. Uma análise por vez (fila), com cache por commit.
 * `cloneUrl` é injetável só para testes (repos locais em fixtures).
 */
export class RemoteAnalyzer {
  private readonly cache = new Map<string, Analysis>();
  private readonly inflight = new Map<string, Promise<Analysis>>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly root: string;

  constructor(
    private readonly limits: RemoteLimits = DEFAULT_LIMITS,
    private readonly cloneUrl: (ref: RepoRef) => string = (r) =>
      `https://github.com/${r.owner}/${r.repo}.git`,
    /** Só para testes: permite clonar repositórios locais (file://). */
    private readonly allowLocalClone = false,
  ) {
    this.root = join(tmpdir(), 'structcraft-remote');
    rmSync(this.root, { recursive: true, force: true });
    mkdirSync(this.root, { recursive: true });
  }

  /** Análise em cache (sem clonar), se existir e estiver válida. */
  cached(ref: RepoRef): Analysis | undefined {
    const hit = this.cache.get(repoSlug(ref));
    if (!hit) return undefined;
    if (Date.now() - hit.analyzedAt > this.limits.cacheTtlMs) {
      this.evict(repoSlug(ref));
      return undefined;
    }
    // LRU: reinsere no fim
    this.cache.delete(hit.key);
    this.cache.set(hit.key, hit);
    return hit;
  }

  analyze(ref: RepoRef): Promise<Analysis> {
    const key = repoSlug(ref);
    const hit = this.cached(ref);
    if (hit) return Promise.resolve(hit);
    const running = this.inflight.get(key);
    if (running) return running;
    const job = this.queue.then(() => this.cloneAndScan(ref));
    this.queue = job.catch(() => undefined);
    this.inflight.set(key, job);
    void job.finally(() => this.inflight.delete(key)).catch(() => undefined);
    return job;
  }

  private async cloneAndScan(ref: RepoRef): Promise<Analysis> {
    const key = repoSlug(ref);
    const base = join(this.root, key.replace(/[^A-Za-z0-9_.-]/g, '_'));
    const dir = join(base, ref.repo);
    rmSync(base, { recursive: true, force: true });
    mkdirSync(base, { recursive: true });
    try {
      const args = [
        'clone',
        '--depth',
        '1',
        '--single-branch',
        '--no-tags',
        ...(ref.ref ? ['--branch', ref.ref] : []),
        this.cloneUrl(ref),
        dir,
      ];
      try {
        await run('git', [...gitSafety(this.allowLocalClone), ...args], {
          env: GIT_ENV,
          timeout: this.limits.cloneTimeoutMs,
          maxBuffer: 1 << 20,
        });
      } catch (error) {
        const text = (error as { stderr?: string }).stderr ?? (error as Error).message;
        if ((error as { killed?: boolean }).killed)
          throw new RemoteError(
            'O clone demorou demais; o repositório pode ser grande demais para o modo online.',
            413,
          );
        if (
          /not found|could not read|Authentication|terminal prompts disabled|does not appear to be a git repository|does not exist/i.test(
            text,
          )
        ) {
          throw new RemoteError(
            `Repositório não encontrado ou privado: ${key}. Para repositórios privados, rode o StructCraft localmente.`,
            404,
          );
        }
        if (/Remote branch .* not found/i.test(text))
          throw new RemoteError(`Branch ou tag não encontrada: ${ref.ref ?? ''}`, 404);
        throw new RemoteError(`Falha ao clonar ${key}.`, 502);
      }
      const { stdout } = await run('git', ['-C', dir, 'rev-parse', 'HEAD'], { env: GIT_ENV });
      const sha = stdout.trim();
      rmSync(join(dir, '.git'), { recursive: true, force: true });

      const { bytes, codeFiles } = measure(dir);
      if (bytes > this.limits.maxMegabytes * 1024 * 1024) {
        throw new RemoteError(
          `Repositório grande demais para o modo online (${Math.round(bytes / 1048576)} MB, limite ${this.limits.maxMegabytes} MB). Rode localmente.`,
          413,
        );
      }
      if (codeFiles > this.limits.maxFiles) {
        throw new RemoteError(
          `Repositório com ${codeFiles} arquivos de código; o limite online é ${this.limits.maxFiles}. Rode localmente.`,
          413,
        );
      }
      if (codeFiles === 0)
        throw new RemoteError('Nenhum arquivo TypeScript/JavaScript encontrado no repositório.', 422);

      const { model } = scanWorkspace(dir);
      const config = loadWorkspace(dir).config;
      const modelPath = join(base, 'model.json');
      writeFileSync(modelPath, stableStringify(model));
      const analysis: Analysis = {
        key,
        ref,
        sha,
        dir,
        modelPath,
        model,
        config,
        files: model.nodes.filter((n) => n.kind === 'file').length,
        analyzedAt: Date.now(),
      };
      this.cache.set(key, analysis);
      while (this.cache.size > this.limits.cacheSize) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.evict(oldest);
      }
      return analysis;
    } catch (error) {
      rmSync(base, { recursive: true, force: true });
      throw error;
    }
  }

  private evict(key: string): void {
    const hit = this.cache.get(key);
    this.cache.delete(key);
    if (hit) rmSync(join(hit.dir, '..'), { recursive: true, force: true });
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);

/** Tamanho total e quantidade de arquivos de código, sem seguir links simbólicos. */
function measure(dir: string): { bytes: number; codeFiles: number } {
  let bytes = 0;
  let codeFiles = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      const info = lstatSync(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        if (!SKIP.has(entry)) stack.push(path);
        continue;
      }
      bytes += info.size;
      if (CODE.test(entry) && !entry.endsWith('.d.ts')) codeFiles++;
    }
  }
  return { bytes, codeFiles };
}

export function dirExists(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}
