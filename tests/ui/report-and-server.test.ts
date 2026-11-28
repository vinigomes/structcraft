import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCli } from '../../cli/program.js';
import { API_HEADER, resolveFileId, startUiServer, type UiServer } from '../../cli/ui.js';
import { createRegistry } from '../../core/commands/index.js';
import { PAYLOAD_ELEMENT_ID, type UiPayload } from '../../core/model/payload.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

function extractPayload(html: string): UiPayload {
  const match = new RegExp(
    `<script id="${PAYLOAD_ELEMENT_ID}" type="application/json">([\\s\\S]*?)</script>`,
  ).exec(html);
  if (!match?.[1]) throw new Error('payload não encontrado');
  return JSON.parse(match[1]) as UiPayload;
}

describe('report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'structcraft-report-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('gera HTML autocontido com o modelo embutido e sem vazar credenciais', async () => {
    const out = join(dir, 'r.html');
    const code = await runCli(createRegistry(), ['report', join(FIXTURES_DIR, 'submodule'), '--out', out], {
      stdout: () => undefined,
      stderr: () => undefined,
      cwd: dir,
    });
    expect(code).toBe(0);
    expect(existsSync(out)).toBe(true);
    const html = readFileSync(out, 'utf8');
    expect(html).not.toMatch(/<script[^>]+src=/); // tudo embutido
    expect(html).not.toContain('FAKE-TOKEN');
    const payload = extractPayload(html);
    expect(payload.mode).toBe('report');
    expect(payload.model.nodes.some((n) => n.id === 'submodule:src/shared')).toBe(true);
    expect(html).toContain('<title>submodule — StructCraft</title>');
  });
});

describe('servidor da interface', () => {
  let ui: UiServer;
  const opened: [string, number][] = [];

  beforeAll(async () => {
    ui = await startUiServer({
      target: join(FIXTURES_DIR, 'layers'),
      port: 0,
      openFile: (path, line) => opened.push([path, line]),
    });
  });
  afterAll(() => ui.close());

  it('serve a interface com payload live', async () => {
    const res = await fetch(ui.url);
    expect(res.status).toBe(200);
    expect(extractPayload(await res.text()).mode).toBe('live');
  });

  it('exige o cabeçalho da API e host local', async () => {
    expect((await fetch(`${ui.url}api/payload`)).status).toBe(403);
    expect((await fetch(`${ui.url}api/payload`, { headers: { [API_HEADER]: '1' } })).status).toBe(200);
  });

  it('abre arquivo no editor só dentro do repo', async () => {
    const post = (file: string) =>
      fetch(`${ui.url}api/open`, {
        method: 'POST',
        headers: { [API_HEADER]: '1', 'content-type': 'application/json' },
        body: JSON.stringify({ file, line: 3 }),
      });
    expect((await post('layers:../../package.json')).status).toBe(400);
    expect((await post('outro:src/x.ts')).status).toBe(400);
    expect((await post('layers:src/shared/money.ts')).status).toBe(204);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.[0].endsWith(join('layers', 'src', 'shared', 'money.ts'))).toBe(true);
    expect(opened[0]?.[1]).toBe(3);
  });

  it('reanalisa sob demanda', async () => {
    const res = await fetch(`${ui.url}api/rescan`, { method: 'POST', headers: { [API_HEADER]: '1' } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as UiPayload).model.workspace).toBe('layers');
  });

  it('resolveFileId bloqueia caminhos fora do repo', () => {
    const roots = { r: join(FIXTURES_DIR, 'layers') };
    expect(resolveFileId(roots, 'r:../aliases/package.json')).toBeUndefined();
    expect(resolveFileId(roots, 'r:src/shared/money.ts')).toBeDefined();
  });
});
