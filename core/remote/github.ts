import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
 * Análise de repositórios do GitHub, do GitLab (gitlab.com) e do Bitbucket (bitbucket.org) para o
 * modo online (`structcraft serve`). Só aceita endereços desses sites; nunca caminhos locais. O
 * código é só lido (nunca executado).
 */

/** Único GitLab aceito por enquanto (sem instâncias próprias). */
export const GITLAB_HOST = 'gitlab.com';
/** Bitbucket Cloud (sem Bitbucket Data Center). */
export const BITBUCKET_HOST = 'bitbucket.org';

export type RepoHost = typeof GITLAB_HOST | typeof BITBUCKET_HOST;

export interface RepoRef {
  /** Dono: usuário ou organização (workspace no Bitbucket); no GitLab pode ter subgrupos ("grupo/sub"). */
  owner: string;
  repo: string;
  /** Branch ou tag; undefined = branch padrão. */
  ref?: string;
  /** Site do repositório; ausente = GitHub (mantém as chaves guardadas de antes). */
  host?: RepoHost;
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
/** Subgrupos do GitLab vão até 20 níveis. */
const MAX_GITLAB_DEPTH = 20;

const validName = (name: string) => NAME.test(name) && !name.startsWith('.');
/** No GitLab e no Bitbucket, um trecho do caminho também não começa com hífen. */
const validGitLabName = (name: string) => validName(name) && !name.startsWith('-');
const validBitbucketName = validGitLabName;

function checkRef(ref: string | undefined): void {
  if (ref !== undefined && (!REF.test(ref) || ref.includes('..')))
    throw new RemoteError('Branch ou tag inválida.', 400);
}

/**
 * Aceita "dono/repo", "https://github.com/dono/repo(.git)" e ".../tree/<ref>" (GitHub), e
 * "gitlab.com/grupo[/sub]/projeto(.git)" e ".../-/tree/<ref>" (GitLab), e
 * "bitbucket.org/workspace/repo(.git)" e ".../src/<ref>" ou ".../branch/<ref>" (Bitbucket).
 */
export function parseRepo(input: string): RepoRef {
  const text = input.trim().replace(/\/+$/, '');
  const gitlab = /^(?:https?:\/\/)?(?:www\.)?gitlab\.com\/([^\s#?]+)(?:[#?].*)?$/i.exec(text);
  if (gitlab?.[1]) return parseGitLabPath(gitlab[1]);
  // o endereço de clone do Bitbucket traz o usuário antes do site ("https://ana@bitbucket.org/...")
  const bitbucket = /^(?:https?:\/\/)?(?:[^@/\s]+@)?(?:www\.)?bitbucket\.org\/([^\s#?]+)(?:[#?].*)?$/i.exec(
    text,
  );
  if (bitbucket?.[1]) return parseBitbucketPath(bitbucket[1]);
  const short = /^([^/\s]+)\/([^/\s]+)$/.exec(text);
  const url =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:\/tree\/([^\s#?]+))?(?:[#?].*)?$/i.exec(
      text,
    );
  const m = url ?? short;
  if (!m?.[1] || !m[2])
    throw new RemoteError(
      'Informe um repositório do GitHub, do GitLab ou do Bitbucket, por exemplo "expressjs/express", "gitlab.com/grupo/projeto" ou "bitbucket.org/workspace/repo".',
      400,
    );
  const owner = m[1];
  const repo = m[2].replace(/\.git$/, '');
  const ref = url?.[3];
  if (!validName(owner) || !validName(repo)) throw new RemoteError('Nome de repositório inválido.', 400);
  checkRef(ref);
  return ref ? { owner, repo, ref } : { owner, repo };
}

/** "grupo/sub/projeto(.git)" seguido, opcionalmente, de "/-/tree/<ref>" ou outra página do projeto. */
function parseGitLabPath(path: string): RepoRef {
  const [project = '', page] = path.split('/-/', 2);
  const tree = page ? /^tree\/(.+)$/.exec(page) : null;
  const ref = tree?.[1];
  const parts = project.replace(/\.git$/, '').split('/');
  const repo = parts.pop() ?? '';
  if (parts.length === 0 || parts.length >= MAX_GITLAB_DEPTH || ![...parts, repo].every(validGitLabName))
    throw new RemoteError('Nome de projeto do GitLab inválido.', 400);
  checkRef(ref);
  return { owner: parts.join('/'), repo, ...(ref ? { ref } : {}), host: GITLAB_HOST };
}

/** "workspace/repo(.git)" seguido, opcionalmente, de "/src/<ref>", "/branch/<ref>" ou outra página. */
function parseBitbucketPath(path: string): RepoRef {
  const [workspace = '', rawRepo = '', page, ...rest] = path.split('/');
  const repo = rawRepo.replace(/\.git$/, '');
  if (!validBitbucketName(workspace) || !validBitbucketName(repo))
    throw new RemoteError('Nome de repositório do Bitbucket inválido.', 400);
  const ref = (page === 'src' || page === 'branch') && rest.length > 0 ? rest.join('/') : undefined;
  checkRef(ref);
  return { owner: workspace, repo, ...(ref ? { ref } : {}), host: BITBUCKET_HOST };
}

/** "dono/repo@ref" no GitHub; "gitlab.com/grupo/projeto@ref" no GitLab; "bitbucket.org/ws/repo@ref". */
export function repoSlug(ref: RepoRef): string {
  return `${repoName(ref)}${ref.ref ? `@${ref.ref}` : ''}`;
}

/** Nome do repositório sem branch: "dono/repo", "gitlab.com/grupo/projeto" ou "bitbucket.org/ws/repo". */
export function repoName(ref: RepoRef): string {
  return `${ref.host ? `${ref.host}/` : ''}${ref.owner}/${ref.repo}`;
}

/** O caminho inverso de `repoSlug` (o slug é o que viaja no evento da Lambda de análise). */
export function parseSlug(slug: string): RepoRef {
  const at = slug.indexOf('@');
  const path = at < 0 ? slug : slug.slice(0, at);
  const ref = at < 0 ? undefined : slug.slice(at + 1);
  const url = path.startsWith(`${GITLAB_HOST}/`)
    ? `https://${path}${ref !== undefined ? `/-/tree/${ref}` : ''}`
    : path.startsWith(`${BITBUCKET_HOST}/`)
      ? `https://${path}${ref !== undefined ? `/src/${ref}` : ''}`
      : `https://github.com/${path}${ref !== undefined ? `/tree/${ref}` : ''}`;
  const parsed = parseRepo(url);
  if (repoSlug(parsed) !== slug) throw new RemoteError('Repositório inválido.', 400);
  return parsed;
}

/** O mesmo repositório em outra branch ou tag. */
export function withBranch(ref: RepoRef, name: string): RepoRef {
  checkRef(name);
  return { ...ref, ref: name };
}

/** Nome do site, para mensagens. */
export function providerName(ref: Pick<RepoRef, 'host'>): string {
  return ref.host === GITLAB_HOST ? 'GitLab' : ref.host === BITBUCKET_HOST ? 'Bitbucket' : 'GitHub';
}

/** Endereço web do repositório (sem branch). */
export function repoUrl(ref: RepoRef): string {
  return `https://${ref.host ?? 'github.com'}/${ref.owner}/${ref.repo}`;
}

/** Caminho da interface pública: /r/dono/repo, /r/gitlab.com/grupo/projeto ou /r/bitbucket.org/ws/repo. */
export function viewPath(ref: RepoRef): string {
  const path = [...(ref.host ? [ref.host] : []), ...ref.owner.split('/'), ref.repo]
    .map(encodeURIComponent)
    .join('/');
  return `/r/${path}${ref.ref ? `?ref=${encodeURIComponent(ref.ref)}` : ''}`;
}

/** O que dizer quando a pessoa logada não alcança o repositório. */
function accessHint(ref: RepoRef): string {
  if (ref.host === GITLAB_HOST)
    return 'Confira o nome e se sua conta do GitLab conectada ao StructCraft enxerga esse projeto.';
  if (ref.host === BITBUCKET_HOST)
    return 'Confira o nome e se sua conta do Bitbucket conectada ao StructCraft enxerga esse repositório.';
  return 'Confira o nome e se o app do StructCraft no GitHub está instalado nesse repositório.';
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
 * Credencial do clone por variável de ambiente do processo do git, restrita ao site do
 * repositório. Nunca na URL (que aparece em erros e logs) nem em arquivo. Restringir ao host
 * impede que outro servidor receba o token.
 */
function authHeaderEnv(host: string, user: string, token: string): Record<string, string> {
  const basic = Buffer.from(`${user}:${token}`, 'utf8').toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.https://${host}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
}

export function githubAuthEnv(token: string): Record<string, string> {
  return authHeaderEnv('github.com', 'x-access-token', token);
}

/** Token OAuth do GitLab no clone por https: usuário "oauth2". */
export function gitlabAuthEnv(token: string): Record<string, string> {
  return authHeaderEnv(GITLAB_HOST, 'oauth2', token);
}

/** Token OAuth do Bitbucket no clone por https: usuário "x-token-auth". */
export function bitbucketAuthEnv(token: string): Record<string, string> {
  return authHeaderEnv(BITBUCKET_HOST, 'x-token-auth', token);
}

/** Credencial do clone para o site do repositório. */
export function cloneAuthEnv(ref: RepoRef, token: string): Record<string, string> {
  if (ref.host === GITLAB_HOST) return gitlabAuthEnv(token);
  if (ref.host === BITBUCKET_HOST) return bitbucketAuthEnv(token);
  return githubAuthEnv(token);
}

/**
 * Resultado de uma análise, pronto para guardar: só o que é derivado do código (modelo,
 * configuração, baseline), nunca os arquivos. É o que um job grava e o que os comandos leem
 * (via `CommandContext.source`) depois que o clone já foi apagado.
 */
export interface StoredAnalysis {
  schemaVersion: 1;
  key: string;
  /**
   * Conta dona do resultado (`acct:<id>`). Ausente = repositório público analisado sem login.
   * Resultados de uma conta nunca são servidos para outra.
   */
  scope?: string;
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

/**
 * Acesso de quem pediu a análise. Sem ele, só repositórios públicos e resultado compartilhado.
 * Com ele, o resultado fica na conta (`scope`) e o clone usa o token da pessoa.
 */
export interface RepoAccess {
  /** Dono do resultado, no formato `acct:<id>`. */
  scope: string;
  /**
   * Token da pessoa no site do repositório (GitHub, GitLab ou Bitbucket), renovado se preciso. Nunca vai
   * para log, URL ou arquivo.
   */
  token(ref: RepoRef): Promise<string>;
  /** A pessoa ainda enxerga o repositório? Conferido antes de servir um resultado guardado. */
  canRead(ref: RepoRef): Promise<boolean>;
}

/** Prefixo dos escopos de conta; ":" não aparece em nomes de repositório, então não colide com repos públicos. */
export const ACCOUNT_SCOPE_PREFIX = 'acct:';

/** Chave do resultado guardado: o slug do repo, precedido da conta quando há login. */
export function storeKey(slug: string, scope?: string): string {
  return scope ? `${scope}/${slug}` : slug;
}

export function storeKeyOf(analysis: Pick<StoredAnalysis, 'key' | 'scope'>): string {
  return storeKey(analysis.key, analysis.scope);
}

/** Roda uma análise do começo ao fim (clona, varre, apaga). Hoje no processo; depois numa Lambda. */
export type AnalysisJob = (ref: RepoRef, access?: RepoAccess) => Promise<StoredAnalysis>;

/** Onde os resultados ficam guardados. Hoje em memória; depois S3 + DynamoDB. */
export interface ResultStore {
  /** `key` é a chave de `storeKey()`. */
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
export async function runAnalysisJob(
  ref: RepoRef,
  options: JobOptions = {},
  access?: RepoAccess,
): Promise<StoredAnalysis> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const cloneUrl = options.cloneUrl ?? ((r: RepoRef) => `${repoUrl(r)}.git`);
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
    // fora do try do clone: "conecte o GitHub/GitLab/Bitbucket" chega à pessoa como foi escrito
    const env = access ? { ...GIT_ENV, ...cloneAuthEnv(ref, await access.token(ref)) } : GIT_ENV;
    try {
      await run('git', [...gitSafety(options.allowLocalClone ?? false), ...args], {
        env,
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
          access
            ? `Sem acesso a ${key}. ${accessHint(ref)}`
            : `Repositório não encontrado ou privado: ${key}. Para repositórios privados, entre com o ${providerName(ref)} ou rode o StructCraft localmente.`,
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
      ...(access ? { scope: access.scope } : {}),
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
    const key = storeKeyOf(analysis);
    this.items.delete(key);
    this.items.set(key, analysis);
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
  /** De quanto em quanto tempo reconferir o acesso da pessoa a um resultado guardado. */
  accessRecheckMs?: number;
  now?: () => number;
}

/**
 * Coordena as análises: responde do resultado guardado quando existe; senão dispara o job
 * (um por vez, sem repetir o mesmo repo em paralelo) e guarda o resultado.
 *
 * Com `RepoAccess`, o resultado fica na conta da pessoa e, antes de servir um resultado
 * guardado, o acesso ao repositório é reconferido no site dele (no máximo a cada 5 minutos).
 */
export class RemoteAnalyzer {
  private readonly inflight = new Map<string, Promise<StoredAnalysis>>();
  private readonly checkedAt = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly job: AnalysisJob;
  private readonly store: ResultStore;
  private readonly workRoot: string;
  private readonly recheckMs: number;
  private readonly now: () => number;

  constructor(options: AnalyzerOptions = {}) {
    const limits = options.limits ?? DEFAULT_LIMITS;
    // pasta só desta instância: dispose() não pode apagar os clones de outro servidor no mesmo host
    this.workRoot = options.workRoot ?? join(DEFAULT_WORK_ROOT, `${String(process.pid)}-${randomUUID()}`);
    this.job =
      options.job ??
      ((ref, access) => runAnalysisJob(ref, { ...options, limits, workRoot: this.workRoot }, access));
    this.store = options.store ?? new MemoryResultStore(limits.cacheSize, limits.cacheTtlMs);
    this.recheckMs = options.accessRecheckMs ?? 5 * 60_000;
    this.now = options.now ?? Date.now;
  }

  /** Resultado guardado (sem clonar), se existir e a pessoa ainda tiver acesso. */
  async cached(ref: RepoRef, access?: RepoAccess): Promise<StoredAnalysis | undefined> {
    const key = storeKey(repoSlug(ref), access?.scope);
    const hit = await this.store.get(key);
    if (!hit || !access) return hit;
    await this.confirmAccess(key, ref, access);
    return hit;
  }

  /** Resultado guardado pela chave de `storeKey()` (links assinados da interface). */
  byStoreKey(key: string): Promise<StoredAnalysis | undefined> {
    return this.store.get(key);
  }

  /** Está rodando agora? */
  running(ref: RepoRef, access?: RepoAccess): boolean {
    return this.inflight.has(storeKey(repoSlug(ref), access?.scope));
  }

  async analyze(ref: RepoRef, access?: RepoAccess): Promise<StoredAnalysis> {
    const key = storeKey(repoSlug(ref), access?.scope);
    const hit = await this.cached(ref, access);
    if (hit) return hit;
    const running = this.inflight.get(key);
    if (running) return running;
    const job = this.queue.then(async () => {
      const analysis = await this.job(ref, access);
      await this.store.put(analysis);
      // o clone com o token da pessoa acabou de provar o acesso
      if (access) this.checkedAt.set(key, this.now());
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
  async analyzeWithin(ref: RepoRef, waitMs: number, access?: RepoAccess): Promise<WaitResult> {
    const job = this.analyze(ref, access);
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

  private async confirmAccess(key: string, ref: RepoRef, access: RepoAccess): Promise<void> {
    const last = this.checkedAt.get(key);
    if (last !== undefined && this.now() - last < this.recheckMs) return;
    if (!(await access.canRead(ref))) {
      this.checkedAt.delete(key);
      throw new RemoteError(`Sem acesso a ${repoSlug(ref)}. ${accessHint(ref)}`, 403);
    }
    this.checkedAt.set(key, this.now());
    if (this.checkedAt.size > 10_000) this.checkedAt.clear();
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
