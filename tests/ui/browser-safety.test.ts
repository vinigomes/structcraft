import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const BROWSER_DIRS = ['core/analysis', 'core/model'];
const FORBIDDEN = [
  /from ['"]node:/,
  /from ['"]ts-morph['"]/,
  /from ['"]yaml['"]/,
  /from ['"]\.\.\/extract\//,
  /from ['"]fs['"]/,
];

describe('código que roda no navegador', () => {
  for (const dir of BROWSER_DIRS) {
    for (const file of readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.ts'))) {
      it(`${dir}/${file} não importa nada de Node`, () => {
        const text = readFileSync(join(ROOT, dir, file), 'utf8');
        for (const pattern of FORBIDDEN) expect(text).not.toMatch(pattern);
      });
    }
  }
});
