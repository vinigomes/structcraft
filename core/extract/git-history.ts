import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { redactUrl } from '../security/redact.js';

/**
 * Leitura do histórico do git para `structcraft history`.
 * O repositório do usuário nunca é alterado: cada commit é materializado numa pasta temporária
 * com um índice próprio (GIT_INDEX_FILE), sem worktree, branch ou checkout no repo original.
 */

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

export interface CommitInfo {
  sha: string;
  /** Data do committer, ISO 8601. */
  date: string;
  subject: string;
}

/** Ambiente neutro: sem prompt de credencial, sem config global/sistema, sem smudge de LFS (rede). */
function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_LFS_SKIP_SMUDGE: '1',
    ...extra,
  };
}

const SAFETY = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.symlinks=false', '-c', 'core.fsmonitor=false'];

function git(cwd: string, args: string[], env?: Record<string, string>): string {
  try {
    return execFileSync('git', [...SAFETY, ...args], {
      cwd,
      env: gitEnv(env),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT')
      throw new GitError('git não encontrado no PATH: o histórico precisa do git instalado.');
    const detail = (e.stderr ?? e.message).trim().split('\n')[0] ?? '';
    throw new GitError(redactUrl(detail));
  }
}

/** Raiz do repositório git que contém `dir`. */
export function gitRoot(dir: string): string {
  let out: string;
  try {
    out = git(dir, ['rev-parse', '--show-toplevel']);
  } catch (error) {
    if (error instanceof GitError && /not a git repository/i.test(error.message))
      throw new GitError(`Não é um repositório git: ${dir}`);
    throw error;
  }
  return realpathSync.native(out.trim());
}

export function isShallow(root: string): boolean {
  return git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
}

/** Faixa aceita: refs e intervalos do git (`HEAD`, `main`, `v1.0..HEAD`, `abc123`), nunca opções. */
const RANGE_PATTERN = /^[A-Za-z0-9._/@{}^~-]+(?:\.\.\.?[A-Za-z0-9._/@{}^~-]+)?$/;

export function validateRange(range: string): void {
  if (!RANGE_PATTERN.test(range) || range.startsWith('-') || range.includes('..-'))
    throw new GitError(`Faixa de commits inválida: "${range}". Use algo como HEAD, main ou v1.0..HEAD.`);
}

/**
 * Commits da faixa, do mais antigo para o mais novo, seguindo só o primeiro pai
 * (a linha principal: cada merge conta como um ponto, sem os commits internos da branch).
 */
export function listCommits(root: string, range: string, since?: string): CommitInfo[] {
  validateRange(range);
  const args = ['log', '--first-parent', '--reverse', '--format=%H%x1f%cI%x1f%s%x1e'];
  if (since) {
    if (since.startsWith('-')) throw new GitError(`Data inválida: "${since}"`);
    args.push(`--since=${since}`);
  }
  args.push('--end-of-options', range, '--');
  return git(root, args)
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = '', date = '', subject = ''] = r.split('\x1f');
      return { sha, date, subject: redactUrl(subject) };
    });
}

/** ID da árvore de `relPath` no commit (muda só quando algo dentro dela muda), ou undefined se não existir. */
export function treeId(root: string, sha: string, relPath: string): string | undefined {
  const spec = relPath === '' ? `${sha}^{tree}` : `${sha}:${relPath}`;
  try {
    return git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', spec]).trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pasta temporária onde cada commit é materializado. A pasta tem o mesmo nome do repo,
 * para os IDs dos nós ("<repo>:<caminho>") baterem com os da análise normal.
 * Entre commits, o git só reescreve os arquivos que mudaram.
 */
export class CommitCheckout {
  readonly dir: string;
  private readonly tmp: string;
  private readonly gitDir: string;
  private readonly index: string;

  constructor(private readonly root: string) {
    this.tmp = mkdtempSync(join(tmpdir(), 'structcraft-history-'));
    this.dir = join(this.tmp, basename(root));
    mkdirSync(this.dir);
    this.gitDir = git(root, ['rev-parse', '--absolute-git-dir']).trim();
    this.index = join(this.tmp, 'index');
  }

  checkout(sha: string): void {
    git(this.root, ['read-tree', '--reset', '-u', sha], {
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.dir,
      GIT_INDEX_FILE: this.index,
    });
  }

  dispose(): void {
    if (existsSync(this.tmp)) rmSync(this.tmp, { recursive: true, force: true });
  }
}
