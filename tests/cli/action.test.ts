import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FIXTURES_DIR } from '../helpers/golden.js';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..');
const work = mkdtempSync(join(tmpdir(), 'structcraft-action-'));
const repo = join(work, 'meu-repo');

interface Call {
  method: string;
  url: string;
  body?: { body: string };
}
const calls: Call[] = [];
const comments: { id: number; body: string }[] = [];
let api = '';
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const body = raw ? (JSON.parse(raw) as { body: string }) : undefined;
    calls.push({ method: req.method ?? '', url: req.url ?? '', ...(body ? { body } : {}) });
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization === 'Bearer proibido') {
      res.statusCode = 403;
      res.end('{"message":"Resource not accessible by integration"}');
    } else if (req.method === 'GET') {
      res.end(JSON.stringify(comments));
    } else if (req.method === 'POST' && body) {
      comments.push({ id: comments.length + 1, body: body.body });
      res.statusCode = 201;
      res.end(JSON.stringify(comments.at(-1)));
    } else if (req.method === 'PATCH' && body) {
      const id = Number(req.url?.split('/').at(-1));
      const c = comments.find((x) => x.id === id);
      if (c) c.body = body.body;
      res.end(JSON.stringify(c));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
});

const sh = (args: string[]) =>
  execFileSync('git', ['-c', 'user.email=ci@example.com', '-c', 'user.name=ci', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();

let baseSha = '';
let headSha = '';

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cpSync(join(FIXTURES_DIR, 'layers'), repo, { recursive: true });
  sh(['init', '-q', '-b', 'main']);
  sh(['add', '-A']);
  sh(['commit', '-qm', 'base']);
  baseSha = sh(['rev-parse', 'HEAD']);
  appendFileSync(
    join(repo, 'src/modules/order/dao.ts'),
    "import { router } from './router';\nexport const r = router;\n",
  );
  sh(['commit', '-qam', 'pr']);
  headSha = sh(['rev-parse', 'HEAD']);
  writeFileSync(
    join(work, 'event.json'),
    JSON.stringify({ pull_request: { number: 7, base: { sha: baseSha }, head: { sha: headSha } } }),
  );
});

afterAll(() => {
  server.close();
  rmSync(work, { recursive: true, force: true });
});

function runAction(inputs: Record<string, string>) {
  const runner = join(work, `runner-${String(calls.length)}-${String(Date.now())}`);
  mkdirSync(runner, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'],
    HOME: process.env['HOME'],
    GITHUB_WORKSPACE: repo,
    GITHUB_EVENT_PATH: join(work, 'event.json'),
    GITHUB_REPOSITORY: 'dono/repo',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_API_URL: api,
    RUNNER_TEMP: runner,
    GITHUB_OUTPUT: join(runner, 'output'),
    GITHUB_STEP_SUMMARY: join(runner, 'summary.md'),
    GITHUB_ACTION_PATH: ROOT,
    // Roda o CLI direto do TypeScript, sem build.
    STRUCTCRAFT_CLI: join(ROOT, 'cli', 'main.ts'),
    NODE_OPTIONS: `--import ${import.meta.resolve('tsx')}`,
    INPUT_GITHUB_TOKEN: 'token-de-teste',
    ...Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k}`, v])),
  };
  return new Promise<{ code: number; stdout: string; outputs: string; summary: string }>((done) => {
    const child = spawn(process.execPath, [join(ROOT, 'action', 'main.mjs')], { env });
    let stdout = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stdout += c.toString()));
    child.on('close', (code) => {
      const read = (f: string) => {
        try {
          return readFileSync(join(runner, f), 'utf8');
        } catch {
          return '';
        }
      };
      done({ code: code ?? -1, stdout, outputs: read('output'), summary: read('summary.md') });
    });
  });
}

describe('GitHub Action (action/main.mjs)', () => {
  it('compara base × PR, comenta, anota a linha e falha com fail-on: cycles', async () => {
    const r = await runAction({ FAIL_ON: 'cycles' });
    expect(r.code, r.stdout).toBe(1);
    expect(r.stdout).toContain(
      '::error file=src/modules/order/dao.ts,line=10,title=StructCraft (ciclo)::Ciclo cresceu',
    );
    expect(r.outputs).toContain('passed=false');
    expect(r.outputs).toContain('new-cycles=1');
    expect(r.summary).toContain('<!-- structcraft:pr-report -->');
    expect(r.summary).toContain(`https://github.com/dono/repo/blob/${headSha}/src/modules/order/dao.ts#L10`);
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.url).toBe('/repos/dono/repo/issues/7/comments');
    expect(post?.body?.body).toContain('❌ 1 ciclo novo ou maior');
    // a base é removida no fim
    expect(
      execFileSync('git', ['worktree', 'list'], { cwd: repo, encoding: 'utf8' }).trim().split('\n'),
    ).toHaveLength(1);
  });

  it('na segunda execução atualiza o mesmo comentário; sem fail-on passa', async () => {
    const r = await runAction({});
    expect(r.code, r.stdout).toBe(0);
    expect(r.outputs).toContain('passed=true');
    expect(comments).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    expect(comments[0]?.body).toContain('⚠️ 1 ciclo novo ou maior');
  });

  it('sem permissão para comentar (PR de fork), só avisa e mantém o resultado', async () => {
    const r = await runAction({ GITHUB_TOKEN: 'proibido' });
    expect(r.code, r.stdout).toBe(0);
    expect(r.stdout).toContain('Sem permissão para comentar no PR');
    expect(r.summary).toContain('StructCraft: estrutura neste PR');
  });

  it('rejeita fail-on inválido', async () => {
    const r = await runAction({ FAIL_ON: 'tudo' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('fail-on inválido');
  });
});
