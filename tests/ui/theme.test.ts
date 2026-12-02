import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { canvasColor } from '../../app/src/lib/color.js';

const ROOT = join(import.meta.dirname, '..', '..');
const CSS = readFileSync(join(ROOT, 'app', 'src', 'styles.css'), 'utf8');

/** Declarações "--nome: valor" do primeiro bloco cujo seletor é exatamente `selector`. */
function block(selector: string, from = 0): Map<string, string> {
  const start = CSS.indexOf(`${selector} {`, from);
  if (start === -1) throw new Error(`bloco não encontrado: ${selector}`);
  const body = CSS.slice(CSS.indexOf('{', start) + 1, CSS.indexOf('}', start));
  const decls = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+|color-scheme):\s*([^;]+);/g))
    decls.set(m[1] ?? '', (m[2] ?? '').trim());
  return decls;
}

const light = block(':root');
const darkMedia = block(':root:not([data-theme])', CSS.indexOf('@media (prefers-color-scheme: dark)'));
const dark = block(":root[data-theme='dark'],\n:root[data-theme='hc-dark']");
const hcDark = new Map([
  ...dark,
  ...block(":root[data-theme='hc-dark']", CSS.indexOf("data-theme='hc-dark'] {")),
]);
const hcLight = new Map([...light, ...block(":root[data-theme='hc-light']")]);

/** Tokens que mudam de tema (cores), sem fonte, tamanhos e os aliases var(--t-*). */
const themed = [...light.keys()].filter((k) => {
  const v = light.get(k) ?? '';
  return /^(#|rgba\()/.test(v) || k === 'color-scheme';
});

function rgb(value: string): [number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1] ?? '0', 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  throw new Error(`cor sólida esperada: ${value}`);
}

function luminance(value: string): number {
  const [r, g, b] = rgb(value).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

describe('temas da interface', () => {
  it('o escuro do sistema e o data-theme="dark" usam exatamente as mesmas cores', () => {
    expect([...darkMedia]).toEqual([...dark]);
  });

  it('o tema escuro define todas as cores do claro', () => {
    expect(themed.length).toBeGreaterThan(20);
    for (const token of themed) expect(dark.has(token), token).toBe(true);
    expect(dark.get('color-scheme')).toBe('dark');
  });

  it.each([
    ['claro', light],
    ['escuro', dark],
    ['alto contraste escuro', hcDark],
    ['alto contraste claro', hcLight],
  ])('texto, seleção e ciclos legíveis no tema %s (WCAG)', (_name, t) => {
    const get = (k: string) => t.get(k) ?? '';
    expect(contrast(get('--t-ink'), get('--t-paper-raised'))).toBeGreaterThanOrEqual(7);
    expect(contrast(get('--t-ink'), get('--t-paper-sunk'))).toBeGreaterThanOrEqual(7);
    expect(contrast(get('--t-graphite'), get('--t-paper'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(get('--cinnabar'), get('--t-paper-raised'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(get('--select'), get('--t-paper-raised'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(get('--on-accent'), get('--select'))).toBeGreaterThanOrEqual(4.5);
    // número branco nas células cheias da matriz
    expect(contrast('#ffffff', get('--cell-up'))).toBeGreaterThanOrEqual(3);
    expect(contrast('#ffffff', get('--cell-down'))).toBeGreaterThanOrEqual(3);
    // degraus de nível distinguíveis do fundo
    for (let i = 0; i <= 5; i++) {
      expect(contrast(get(`--strata-${i}`), get('--t-paper-raised')), `strata-${i}`).toBeGreaterThanOrEqual(
        1.8,
      );
    }
  });

  it('no VS Code as superfícies vêm do tema do editor, com o tema próprio como reserva', () => {
    const vscode = block(":root[data-host='vscode']");
    expect(vscode.get('--paper-raised')).toBe('var(--vscode-editor-background, var(--t-paper-raised))');
    expect(vscode.get('--ink')).toBe('var(--vscode-foreground, var(--t-ink))');
    for (const token of ['--paper', '--rule', '--graphite', '--graphite-soft']) {
      expect(vscode.get(token), token).toMatch(/^var\(--vscode-/);
    }
  });

  it('views e painéis não fixam cores fora dos tokens', () => {
    for (const dir of ['views', 'panels']) {
      for (const file of readdirSync(join(ROOT, 'app', 'src', dir))) {
        const text = readFileSync(join(ROOT, 'app', 'src', dir, file), 'utf8')
          // branco sobre as células cheias da matriz vale em todos os temas
          .replaceAll("'#fff'", '');
        expect(text, `${dir}/${file}`).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
      }
    }
  });
});

describe('cores para canvas', () => {
  it('converte color(srgb …) (resultado de color-mix) para rgba', () => {
    expect(canvasColor('color(srgb 0.182627 0.182627 0.182627)')).toBe('rgba(47, 47, 47, 1)');
    expect(canvasColor('color(srgb 1 0 0.5 / 0.25)')).toBe('rgba(255, 0, 128, 0.25)');
    expect(canvasColor('color(srgb 0 0 0 / 50%)')).toBe('rgba(0, 0, 0, 0.5)');
  });

  it('mantém rgb()/hex como estão', () => {
    expect(canvasColor(' rgb(1, 2, 3) ')).toBe('rgb(1, 2, 3)');
    expect(canvasColor('#30408f')).toBe('#30408f');
    expect(canvasColor('')).toBe('#000');
  });
});
