// GitHub Action do StructCraft: compara a estrutura da base com a do PR, comenta e (opcionalmente) falha.
// Sem dependências: só Node 22+, git e a API REST do GitHub (fetch nativo).
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const MARKER = '<!-- structcraft:pr-report -->';
const FAIL_ON = ['none', 'cycles', 'violations', 'regressions'];
const env = process.env;
const actionDir = env['GITHUB_ACTION_PATH'] || dirname(dirname(fileURLToPath(import.meta.url)));

const input = (name, fallback = '') => (env[`INPUT_${name}`] ?? '').trim() || fallback;

/** Escapes de workflow commands (https://docs.github.com/actions/reference/workflow-commands). */
const escData = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
const log = {
  info: (m) => console.log(m),
  warn: (m) => console.log(`::warning title=StructCraft::${escData(m)}`),
  error: (m) => console.log(`::error title=StructCraft::${escData(m)}`),
  group: (m) => console.log(`::group::${escData(m)}`),
  endGroup: () => console.log('::endgroup::'),
};

function sh(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    shell: options.shell ?? false,
    cwd: options.cwd,
    env: options.env ?? env,
  });
  if (res.error) throw res.error;
  if (options.check !== false && res.status !== 0)
    throw new Error(`${cmd} ${args.join(' ')} falhou (${res.status}):\n${res.stderr || res.stdout}`);
  return res;
}
const git = (cwd, args, options = {}) => sh('git', args, { ...options, cwd });

function setOutput(name, value) {
  if (env['GITHUB_OUTPUT']) appendFileSync(env['GITHUB_OUTPUT'], `${name}=${value}\n`);
}

function readEvent() {
  const path = env['GITHUB_EVENT_PATH'];
  if (!path || !existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}

/** Resolve a base para um SHA presente no clone, buscando no remoto se precisar (checkout raso). */
function canonical(p) {
  try {
    return realpathSync.native(resolve(p));
  } catch {
    return resolve(p);
  }
}

function resolveBase(root, ref) {
  const local = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { check: false });
  if (local.status === 0) return local.stdout.trim();
  log.info(`Buscando a base ${ref} no remoto…`);
  git(root, ['fetch', '--no-tags', '--depth=1', 'origin', ref]);
  return git(root, ['rev-parse', 'FETCH_HEAD^{commit}']).stdout.trim();
}

/** Como rodar o CLI: pacote do npm (padrão), compilado do código da Action ("source") ou caminho local. */
function cliCommand() {
  const override = env['STRUCTCRAFT_CLI'];
  if (override) return { cmd: process.execPath, args: [override], shell: false };
  let version = input('STRUCTCRAFT_VERSION');
  if (version === 'source') {
    const bundle = join(actionDir, 'dist', 'bundle', 'main.mjs');
    if (!existsSync(bundle)) {
      log.group('Compilando o StructCraft a partir do código da Action');
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      sh(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: actionDir,
        shell: process.platform === 'win32',
      });
      sh(process.execPath, ['scripts/build-bundle.mjs'], { cwd: actionDir });
      log.endGroup();
    }
    return { cmd: process.execPath, args: [bundle], shell: false };
  }
  if (!version) {
    const pkg = JSON.parse(readFileSync(join(actionDir, 'package.json'), 'utf8'));
    version = pkg.version;
  }
  if (!/^[\w.^~<>=*-]+$/.test(version)) throw new Error(`structcraft-version inválida: ${version}`);
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return { cmd: npx, args: ['--yes', `structcraft@${version}`], shell: process.platform === 'win32' };
}

async function github(method, url, token, body) {
  const res = await globalThis.fetch(url, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'structcraft-action',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`GitHub ${method} ${new URL(url).pathname}: ${res.status} ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : undefined;
}

/** Cria ou atualiza o comentário do StructCraft no PR (identificado pelo marcador). */
async function upsertComment({ api, repo, number, token, body }) {
  const base = `${api}/repos/${repo}/issues/${number}/comments`;
  let existing;
  for (let page = 1; page <= 20 && !existing; page++) {
    const list = await github('GET', `${base}?per_page=100&page=${page}`, token);
    if (!Array.isArray(list) || list.length === 0) break;
    existing = list.find((c) => typeof c.body === 'string' && c.body.includes(MARKER));
    if (list.length < 100) break;
  }
  if (existing) {
    await github('PATCH', `${api}/repos/${repo}/issues/comments/${existing.id}`, token, { body });
    return 'atualizado';
  }
  await github('POST', base, token, { body });
  return 'criado';
}

function annotate(result, pathPrefix) {
  const blocking = {
    none: [],
    cycles: ['cycle'],
    violations: ['cycle', 'rule-violation'],
    regressions: ['cycle', 'rule-violation', 'excess'],
  }[result.failOn];
  for (const f of [...result.newCycles, ...result.newViolations]) {
    const level = blocking.includes(f.kind) ? 'error' : 'warning';
    const props = [`title=${escProp(`StructCraft (${f.kind === 'cycle' ? 'ciclo' : 'regra'})`)}`];
    if (f.location) {
      const file = f.location.file.slice(f.location.file.indexOf(':') + 1);
      props.unshift(`file=${escProp(pathPrefix + file)}`, `line=${f.location.line}`);
    }
    console.log(`::${level} ${props.join(',')}::${escData(f.message)}`);
  }
}

async function main() {
  const failOn = input('FAIL_ON', 'none');
  if (!FAIL_ON.includes(failOn)) throw new Error(`fail-on inválido: "${failOn}" (use ${FAIL_ON.join(', ')})`);
  const maxItems = Number.parseInt(input('MAX_ITEMS', '20'), 10);
  if (!Number.isInteger(maxItems) || maxItems <= 0)
    throw new Error('max-items precisa ser um inteiro positivo');

  const workspace = env['GITHUB_WORKSPACE'] || process.cwd();
  // No Windows o git devolve C:/... e o runner pode usar nomes curtos (RUNNER~1):
  // compara os caminhos canônicos.
  const root = canonical(git(workspace, ['rev-parse', '--show-toplevel']).stdout.trim());
  const target = canonical(resolve(workspace, input('PATH', '.')));
  const relPath = relative(root, target).split('\\').join('/');
  if (relPath.startsWith('..') || isAbsolute(relPath))
    throw new Error(`path fora do repositório: ${input('PATH')}`);

  const event = readEvent();
  const pr = event.pull_request;
  const zero = /^0+$/;
  const baseRef =
    input('BASE_REF') || pr?.base?.sha || (event.before && !zero.test(event.before) ? event.before : '');
  if (!baseRef) {
    log.warn('Sem base para comparar (informe base-ref fora de pull_request/push). Nada a fazer.');
    setOutput('passed', 'true');
    return 0;
  }
  const baseSha = resolveBase(root, baseRef);
  const headSha = pr?.head?.sha || env['GITHUB_SHA'] || git(root, ['rev-parse', 'HEAD']).stdout.trim();

  const temp = env['RUNNER_TEMP'] || tmpdir();
  const baseRoot = join(temp, 'structcraft-base', basename(root));
  const reportFile = join(temp, 'structcraft-report.md');
  if (existsSync(baseRoot)) {
    git(root, ['worktree', 'remove', '--force', baseRoot], { check: false });
    rmSync(baseRoot, { recursive: true, force: true });
  }
  mkdirSync(dirname(baseRoot), { recursive: true });
  log.info(`Base ${baseSha.slice(0, 12)} × PR ${headSha.slice(0, 12)}`);
  git(root, ['worktree', 'add', '--detach', baseRoot, baseSha]);

  try {
    if (existsSync(join(root, '.gitmodules'))) {
      const sub = git(baseRoot, ['submodule', 'update', '--init', '--depth=1'], { check: false });
      if (sub.status !== 0)
        log.warn('Não deu para iniciar os submodules na base; a comparação pode mostrar diferenças neles.');
    }

    const server = env['GITHUB_SERVER_URL'] || 'https://github.com';
    const repo = env['GITHUB_REPOSITORY'];
    const pathPrefix = relPath && relPath !== '.' ? `${relPath}/` : '';
    const linkBase = repo ? `${server}/${repo}/blob/${headSha}/${pathPrefix}` : '';

    const cli = cliCommand();
    const args = [
      ...cli.args,
      'compare',
      target,
      '--base',
      join(baseRoot, relPath),
      '--format',
      'markdown',
      '--out',
      reportFile,
      '--fail-on',
      failOn,
      '--max-items',
      String(maxItems),
      ...(linkBase ? ['--link-base', linkBase] : []),
      '--json',
    ];
    log.group('structcraft compare');
    const res = sh(cli.cmd, args, { cwd: root, shell: cli.shell, check: false });
    if (res.stderr) process.stderr.write(res.stderr);
    log.endGroup();
    let result;
    try {
      result = JSON.parse(res.stdout);
    } catch {
      throw new Error(
        `structcraft compare não devolveu JSON (saída ${res.status}):\n${res.stdout}\n${res.stderr}`,
      );
    }

    const markdown = result.markdown;
    if (env['GITHUB_STEP_SUMMARY']) appendFileSync(env['GITHUB_STEP_SUMMARY'], `${markdown}\n`);
    annotate(result, pathPrefix);
    setOutput('passed', String(result.passed));
    setOutput('new-cycles', String(result.newCycles.length));
    setOutput('new-violations', String(result.newViolations.length));
    setOutput('worse-excess', String(result.worseExcess.length));
    setOutput('new-dependencies', String(result.newDependencies.length));
    setOutput('report', reportFile);

    const token = input('GITHUB_TOKEN');
    if (input('COMMENT', 'true') === 'true' && pr?.number && token && repo) {
      try {
        const what = await upsertComment({
          api: env['GITHUB_API_URL'] || 'https://api.github.com',
          repo,
          number: pr.number,
          token,
          body: markdown,
        });
        log.info(`Comentário ${what} no PR #${pr.number}.`);
      } catch (error) {
        if (error.status === 403 || error.status === 404)
          log.warn(
            'Sem permissão para comentar no PR (PR de fork ou falta "pull-requests: write"). O relatório está no resumo do job.',
          );
        else throw error;
      }
    }

    if (!result.passed) {
      log.error(`Piora estrutural bloqueada por fail-on: ${failOn}. Veja o relatório no resumo do job.`);
      return 1;
    }
    return 0;
  } finally {
    git(root, ['worktree', 'remove', '--force', baseRoot], { check: false });
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    log.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
