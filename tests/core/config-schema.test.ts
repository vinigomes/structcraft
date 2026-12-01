import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { configJsonSchema } from '../../core/model/config-schema.js';
import { configSchema } from '../../core/model/config.js';
import { stableStringify } from '../../core/serialize.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

const SCHEMA_FILE = join(import.meta.dirname, '..', '..', 'schema', 'structcraft.schema.json');

describe('JSON Schema do structcraft.yml', () => {
  it('schema/structcraft.schema.json está em dia com o schema zod', () => {
    const actual = stableStringify(configJsonSchema());
    if (process.env['UPDATE_GOLDEN'] === '1') writeFileSync(SCHEMA_FILE, actual);
    expect(readFileSync(SCHEMA_FILE, 'utf8')).toBe(actual);
  });

  it('descreve as regras novas (mayDependOn, noCycles, severity, id)', () => {
    const text = readFileSync(SCHEMA_FILE, 'utf8');
    for (const key of ['mayDependOn', 'noCycles', 'severity', '"id"', 'forbid']) expect(text).toContain(key);
  });
});

describe('validação do structcraft.yml', () => {
  const parse = (yaml: string) => configSchema.safeParse(parseYaml(yaml));
  const messages = (yaml: string) => {
    const r = parse(yaml);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('aceita os fixtures versionados', () => {
    for (const name of ['layers', 'rules-graph', 'workspace']) {
      const raw: unknown = parseYaml(readFileSync(join(FIXTURES_DIR, name, 'structcraft.yml'), 'utf8'));
      expect(configSchema.safeParse(raw).success, name).toBe(true);
    }
  });

  it('acusa camada inexistente em mayDependOn', () => {
    expect(messages(`layers:\n  - name: a\n    match: ['a/**']\n    mayDependOn: [b]\n`)).toEqual([
      'layers.0.mayDependOn.0: camada "b" não existe em layers',
    ]);
  });

  it('acusa camada e id repetidos', () => {
    const out = messages(
      [
        'layers:',
        "  - { name: a, match: ['a/**'] }",
        "  - { name: a, match: ['b/**'] }",
        'rules:',
        "  - { id: x, noCycles: '**' }",
        "  - { id: x, forbid: { from: 'a/**', to: 'b/**' } }",
      ].join('\n'),
    );
    expect(out).toEqual([
      'layers.1.name: camada "a" declarada mais de uma vez',
      'rules.1.id: id "x" repetido',
    ]);
  });

  it('recusa chave desconhecida em camadas e regras (pega erro de digitação)', () => {
    expect(parse(`layers:\n  - { name: a, match: ['a/**'], mayDependsOn: [] }\n`).success).toBe(false);
    expect(parse(`rules:\n  - { forbid: { from: 'a', to: 'b' }, severty: warning }\n`).success).toBe(false);
  });

  it('recusa severidade inválida', () => {
    expect(parse(`rules:\n  - { noCycles: '**', severity: fatal }\n`).success).toBe(false);
  });
});
