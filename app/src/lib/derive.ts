import { aggregateChildren } from '../../../core/analysis/aggregate.js';
import type { EdgeFilter, Hierarchy } from '../../../core/analysis/hierarchy.js';
import { levelize, type LevelInfo } from '../../../core/analysis/levels.js';

import { canvasColor } from './color.js';

export const EXTERNAL_ID = '@external';

/** Cache de levelização por pai, invalidado junto com a hierarquia. */
export class LevelCache {
  private readonly cache = new Map<string, LevelInfo[]>();

  constructor(
    private readonly h: Hierarchy,
    private readonly filter: EdgeFilter,
  ) {}

  of(parent: string): LevelInfo[] {
    let levels = this.cache.get(parent);
    if (!levels) {
      levels = levelize(aggregateChildren(this.h, parent, this.filter));
      this.cache.set(parent, levels);
    }
    return levels;
  }

  /** Nível e "está em ciclo com irmãos" de um nó. */
  info(id: string): { level: number; tangled: boolean } {
    const parent = this.h.parentOf(id);
    if (parent === undefined) return { level: 0, tangled: false };
    const levels = this.of(parent);
    const me = levels.find((l) => l.node === id);
    if (!me) return { level: 0, tangled: false };
    const tangled = levels.some((l) => l.node !== id && l.component === me.component);
    return { level: me.level, tangled };
  }
}

export interface MatrixRow {
  id: string;
  depth: number;
  /** Ancestrais expandidos (do mais externo ao mais interno) até o foco. */
  groups: string[];
  level: number;
  tangled: boolean;
  composite: boolean;
  /** Linha de cabeçalho de um grupo expandido (sem células próprias). */
  header: boolean;
}

/** Linhas visíveis da matriz: DFS sob o foco, expandindo os nós marcados, em ordem levelizada. */
export function matrixRows(
  h: Hierarchy,
  levels: LevelCache,
  focus: string,
  expanded: ReadonlySet<string>,
  showExternal: boolean,
): MatrixRow[] {
  const rows: MatrixRow[] = [];
  const visit = (parent: string, depth: number, groups: string[]) => {
    for (const info of levels.of(parent)) {
      const id = info.node;
      if (!showExternal && h.get(id)?.external) continue;
      const composite = h.isComposite(id) && h.get(id)?.kind !== 'package';
      const meta = levels.info(id);
      if (composite && expanded.has(id)) {
        rows.push({ id, depth, groups, level: meta.level, tangled: meta.tangled, composite, header: true });
        visit(id, depth + 1, [...groups, id]);
      } else {
        rows.push({ id, depth, groups, level: meta.level, tangled: meta.tangled, composite, header: false });
      }
    }
  };
  visit(focus, 0, []);
  return rows;
}

/**
 * Expansão inicial: segue cadeias de filho único e abre o primeiro nível com vários itens,
 * mais os filhos pequenos dele — a primeira tela já mostra estrutura.
 */
export function initialExpansion(h: Hierarchy, focus: string): Set<string> {
  const expanded = new Set<string>();
  const composite = (id: string) =>
    !h.get(id)?.external && h.isComposite(id) && h.get(id)?.kind !== 'package';
  let current = focus;
  for (let guard = 0; guard < 50; guard++) {
    const kids = h.childrenOf(current).filter(composite);
    const all = h.childrenOf(current).filter((k) => !h.get(k)?.external);
    if (all.length === 1 && kids.length === 1 && kids[0] !== undefined) {
      expanded.add(kids[0]);
      current = kids[0];
      continue;
    }
    break;
  }
  // abre também filhos pequenos do primeiro nível largo (até ~40 linhas no total)
  let budget = 40 - h.childrenOf(current).length;
  for (const k of h.childrenOf(current).filter(composite)) {
    const n = h.childrenOf(k).length;
    if (n <= budget) {
      expanded.add(k);
      budget -= n;
    }
  }
  return expanded;
}

/** Todos os compostos sob `focus` (para "Expandir tudo"), com limite de linhas. */
export function expandAll(h: Hierarchy, focus: string, maxRows = 6000): Set<string> {
  const expanded = new Set<string>();
  const queue = [focus];
  let rows = 0;
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const k of h.childrenOf(id)) {
      if (h.get(k)?.external) continue;
      rows++;
      if (h.isComposite(k) && h.get(k)?.kind !== 'package') {
        if (rows + h.childrenOf(k).length > maxRows) continue;
        expanded.add(k);
        queue.push(k);
      }
    }
  }
  return expanded;
}

export function strataColor(level: number): string {
  const ramp = ['--strata-0', '--strata-1', '--strata-2', '--strata-3', '--strata-4', '--strata-5'];
  return `var(${ramp[Math.min(level, ramp.length - 1)] ?? '--strata-0'})`;
}

/** Valor bruto de uma variável CSS (ex.: a fonte). Para cores use cssColor. */
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#000';
}

/**
 * Cor de uma variável CSS já resolvida (var(), color-mix(), variáveis do VS Code), pronta para
 * canvas. Usa um elemento de prova dentro do body para herdar o tema ativo.
 */
export function cssColor(name: string): string {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return canvasColor(value);
}

export function shortId(id: string): string {
  const idx = id.indexOf(':');
  return idx === -1 ? id : id.slice(idx + 1);
}

/** Desce enquanto houver um único filho composto (ex.: raiz → repo → src). */
export function autoFocus(h: Hierarchy, start: string): string {
  let current = start;
  for (;;) {
    const kids = h.childrenOf(current).filter((k) => !h.get(k)?.external);
    const only = kids[0];
    if (kids.length !== 1 || only === undefined || !h.isComposite(only)) return current;
    current = only;
  }
}
