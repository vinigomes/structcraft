import { execFile } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { Baseline } from '../analysis/findings.js';
import { scanWorkspace } from '../extract/scan.js';
import type { StructcraftConfig } from '../model/config.js';
import type { Model } from '../model/types.js';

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
 * Resultado de uma análise, pronto para guardar: só o que é derivado do código (modelo,
 * configuração, baseline), nunca os arquivos. É o que um job grava e o que os comandos leem
 * (via `CommandContext.source`) depois que o clone já foi apagado.
 */
export interface StoredAnalysis {
  schemaVersion: 1;
  key: string;
  ref: RepoRef;
  sha: string;
  model: Model;
  config: StructcraftConfig;
  baseline?: Baseline;
  files: number;
  analyzedAt: number;
}

/** Mantido como nome curto: toda análise servida vem do resultado guardado. */
export type Analysis = StoredAnalysis;

/** Roda uma análise do começo ao fim (clona, varre, apaga). Hoje no processo; depois numa Lambda. */
export type AnalysisJob = (ref: RepoRef) => Promise<StoredAnalysis>;

/** Onde os resultados ficam guardados. Hoje em memória; depois S3 + DynamoDB. */
export interface ResultStore {
  get(key: string): Promise<StoredAnalysis | undefined>;
  put(analysis: StoredAnalysis): Promise<void>;
}

export interface JobOptions {
  limits?: RemoteLimits;
  /** Só para testes: troca a origem do clone (repos locais em fixtures). */
  cloneUrl?: (ref: RepoRef) => string;
  /** Só para testes: permite clonar repositórios locais (file://). */
  allowLocalClone?: boolean;
  /** Pasta onde cada job cria (e apaga) a sua pasta temporária. */
  workRoot?: string;
}

export const DEFAULT_WORK_ROOT = join(tmpdir(), 'structcraft-remote');

/**
 * O job de análise: clone raso numa pasta só dele, limites, varredura e descarte do código.
 * A pasta é apagada no fim, com sucesso ou erro; o que volta é só o resultado derivado.
 */
export async function runAnalysisJob(ref: RepoRef, options: JobOptions = {}): Promise<StoredAnalysis> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const cloneUrl = options.cloneUrl ?? ((r: RepoRef) => `https://github.com/${r.owner}/${r.repo}.git`);
  const workRoot = options.workRoot ?? DEFAULT_WORK_ROOT;
  const key = repoSlug(ref);
  mkdirSync(workRoot, { recursive: true });
  const base = mkdtempSync(join(workRoot, 'job-'));
  // nome da pasta = repo, para os IDs ficarem "<repo>:<caminho>"
  const dir = join(base, ref.repo);
  try {
    const args = [
      'clone',
      '--depth',
      '1',
      '--single-branch',
      '--no-tags',
      ...(ref.ref ? ['--branch', ref.ref] : []),
      cloneUrl(ref),
      dir,
    ];
    try {
      await run('git', [...gitSafety(options.allowLocalClone ?? false), ...args], {
        env: GIT_ENV,
        timeout: limits.cloneTimeoutMs,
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
    if (bytes > limits.maxMegabytes * 1024 * 1024) {
      throw new RemoteError(
        `Repositório grande demais para o modo online (${Math.round(bytes / 1048576)} MB, limite ${limits.maxMegabytes} MB). Rode localmente.`,
        413,
      );
    }
    if (codeFiles > limits.maxFiles) {
      throw new RemoteError(
        `Repositório com ${codeFiles} arquivos de código; o limite online é ${limits.maxFiles}. Rode localmente.`,
        413,
      );
    }
    if (codeFiles === 0)
      throw new RemoteError('Nenhum arquivo TypeScript/JavaScript encontrado no repositório.', 422);

    const { model, workspace } = scanWorkspace(dir);
    const baseline = readRepoBaseline(join(workspace.rootDir, '.structcraft', 'baseline.json'));
    return {
      schemaVersion: 1,
      key,
      ref,
      sha,
      model,
      config: workspace.config,
      ...(baseline ? { baseline } : {}),
      files: model.nodes.filter((n) => n.kind === 'file').length,
      analyzedAt: Date.now(),
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/** Baseline versionado no repo; ignorado se não existir ou não tiver o formato esperado. */
function readRepoBaseline(file: string): Baseline | undefined {
  if (!existsSync(file) || !lstatSync(file).isFile()) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<Baseline>;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) return undefined;
    return { schemaVersion: 1, entries: parsed.entries };
  } catch {
    return undefined;
  }
}

/** Resultados em memória, com LRU e tempo de vida (o comportamento do modo online de hoje). */
export class MemoryResultStore implements ResultStore {
  private readonly items = new Map<string, StoredAnalysis>();

  constructor(
    private readonly size: number = DEFAULT_LIMITS.cacheSize,
    private readonly ttlMs: number = DEFAULT_LIMITS.cacheTtlMs,
  ) {}

  get(key: string): Promise<StoredAnalysis | undefined> {
    const hit = this.items.get(key);
    if (!hit) return Promise.resolve(undefined);
    this.items.delete(key);
    if (Date.now() - hit.analyzedAt > this.ttlMs) return Promise.resolve(undefined);
    // LRU: reinsere no fim
    this.items.set(key, hit);
    return Promise.resolve(hit);
  }

  put(analysis: StoredAnalysis): Promise<void> {
    this.items.delete(analysis.key);
    this.items.set(analysis.key, analysis);
    while (this.items.size > this.size) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
    }
    return Promise.resolve();
  }
}

export type WaitResult = { status: 'done'; analysis: StoredAnalysis } | { status: 'pending' };

export interface AnalyzerOptions extends JobOptions {
  /** Troca o job (ex.: Lambda). Padrão: `runAnalysisJob` no próprio processo. */
  job?: AnalysisJob;
  store?: ResultStore;
}

/**
 * Coordena as análises: responde do resultado guardado quando existe; senão dispara o job
 * (um por vez, sem repetir o mesmo repo em paralelo) e guarda o resultado.
 */
export class RemoteAnalyzer {
  private readonly inflight = new Map<string, Promise<StoredAnalysis>>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly job: AnalysisJob;
  private readonly store: ResultStore;
  private readonly workRoot: string;

  constructor(options: AnalyzerOptions = {}) {
    const limits = options.limits ?? DEFAULT_LIMITS;
    this.workRoot = options.workRoot ?? DEFAULT_WORK_ROOT;
    this.job = options.job ?? ((ref) => runAnalysisJob(ref, { ...options, limits, workRoot: this.workRoot }));
    this.store = options.store ?? new MemoryResultStore(limits.cacheSize, limits.cacheTtlMs);
  }

  /** Resultado guardado (sem clonar), se existir. */
  cached(ref: RepoRef): Promise<StoredAnalysis | undefined> {
    return this.store.get(repoSlug(ref));
  }

  /** Está rodando agora? */
  running(ref: RepoRef): boolean {
    return this.inflight.has(repoSlug(ref));
  }

  async analyze(ref: RepoRef): Promise<StoredAnalysis> {
    const key = repoSlug(ref);
    const hit = await this.store.get(key);
    if (hit) return hit;
    const running = this.inflight.get(key);
    if (running) return running;
    const job = this.queue.then(async () => {
      const analysis = await this.job(ref);
      await this.store.put(analysis);
      return analysis;
    });
    this.queue = job.catch(() => undefined);
    this.inflight.set(key, job);
    void job.finally(() => this.inflight.delete(key)).catch(() => undefined);
    return job;
  }

  /**
   * Espera a análise por até `waitMs`. Se não terminar a tempo, devolve `pending` e o job
   * continua; a próxima chamada encontra o resultado guardado. Erros dentro do prazo sobem.
   */
  async analyzeWithin(ref: RepoRef, waitMs: number): Promise<WaitResult> {
    const job = this.analyze(ref);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<WaitResult>((ok) => {
      timer = setTimeout(() => {
        ok({ status: 'pending' });
      }, waitMs);
    });
    try {
      return await Promise.race([
        job.then((analysis): WaitResult => ({ status: 'done', analysis })),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
      // o job segue sozinho; um erro depois do prazo aparece na próxima chamada
      job.catch(() => undefined);
    }
  }

  dispose(): void {
    rmSync(this.workRoot, { recursive: true, force: true });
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
