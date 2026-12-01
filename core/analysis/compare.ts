import type { StructcraftConfig } from '../model/config.js';
import { ROOT_ID, type EdgeKind, type Model, type SourceLocation } from '../model/types.js';
import { allCycles, cycleKey } from './cycles.js';
import {
  compareWithBaseline,
  structuralFindings,
  toBaseline,
  type BaselineEntry,
  type KeyedFinding,
} from './findings.js';
import { edgeMatches, Hierarchy } from './hierarchy.js';
import { summarize } from './simulate.js';

/**
 * Comparação estrutural entre dois modelos (base × head), usada para revisar um PR/MR.
 * Pura: roda no navegador. As duas versões são julgadas com a mesma configuração (a do head),
 * para que mudanças de código, e não de regras, apareçam como piora.
 */

export interface ModelMetrics {
  files: number;
  folders: number;
  loc: number;
  /** Arestas folha (dependências entre arquivos e pacotes). */
  edges: number;
  /** Pacotes externos usados. */
  packages: number;
  cycles: number;
  nodesInCycles: number;
  violations: number;
  excessTotal: number;
}

export interface DependencyChange {
  /** Pasta (ou repo) de origem. */
  from: string;
  /** Pasta (ou repo) de destino. */
  to: string;
  weight: number;
  kinds: EdgeKind[];
  /** Primeira linha que cria a dependência (no head). */
  location?: SourceLocation;
}

export interface ModelComparison {
  before: ModelMetrics;
  after: ModelMetrics;
  newCycles: KeyedFinding[];
  newViolations: KeyedFinding[];
  /** Pastas cujo excesso passou do limite ou aumentou. */
  worseExcess: KeyedFinding[];
  /** Achados da base que não existem mais. */
  fixed: BaselineEntry[];
  /** Dependências novas entre pastas (internas). */
  newDependencies: DependencyChange[];
  removedDependencies: DependencyChange[];
  newPackages: string[];
  removedPackages: string[];
}

export type FailOn = 'none' | 'cycles' | 'violations' | 'regressions';

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Renomeia um repo em todos os IDs do modelo. Serve para comparar checkouts do mesmo
 * repo em pastas com nomes diferentes (o nome do repo vem da pasta, por padrão).
 */
export function renameRepo(model: Model, from: string, to: string): Model {
  if (from === to) return model;
  const prefix = `${from}:`;
  const map = (id: string): string =>
    id === from ? to : id.startsWith(prefix) ? `${to}:${id.slice(prefix.length)}` : id;
  const mapLoc = (l: SourceLocation): SourceLocation => ({ ...l, file: map(l.file) });
  return {
    ...model,
    workspace: model.workspace === from ? to : model.workspace,
    nodes: model.nodes.map((n) => ({
      ...n,
      id: map(n.id),
      ...(n.parent !== undefined ? { parent: map(n.parent) } : {}),
      ...(n.kind === 'repo' && n.id === from ? { name: to } : {}),
    })),
    edges: model.edges.map((e) => ({
      ...e,
      from: map(e.from),
      to: map(e.to),
      locations: e.locations.map(mapLoc),
    })),
    findings: model.findings.map((f) => ({
      ...f,
      ...(f.node !== undefined ? { node: map(f.node) } : {}),
      ...(f.location ? { location: mapLoc(f.location) } : {}),
    })),
  };
}

export function metrics(model: Model, config: StructcraftConfig | undefined): ModelMetrics {
  let files = 0;
  let folders = 0;
  let loc = 0;
  let packages = 0;
  for (const n of model.nodes) {
    if (n.kind === 'file' && !n.external) {
      files++;
      loc += n.loc ?? 0;
    } else if ((n.kind === 'folder' || n.kind === 'submodule') && !n.external) folders++;
    else if (n.kind === 'package') packages++;
  }
  return { files, folders, loc, edges: model.edges.length, packages, ...summarize(model, config) };
}

interface FolderDeps {
  deps: Map<string, DependencyChange>;
  packages: Set<string>;
}

/** Dependências agregadas por pasta: arquivo → pasta-pai de cada ponta. Pacotes ficam à parte. */
function folderDependencies(h: Hierarchy, config: StructcraftConfig | undefined): FolderDeps {
  const filter = { includeTypeOnly: config?.analysis?.typeOnlyInCycles ?? false };
  const deps = new Map<string, DependencyChange>();
  const packages = new Set<string>();
  for (const edge of h.model.edges) {
    const target = h.get(edge.to);
    if (target?.kind === 'package') {
      packages.add(edge.to);
      continue;
    }
    if (!edgeMatches(edge, filter)) continue;
    const from = h.parentOf(edge.from);
    const to = h.parentOf(edge.to);
    if (from === undefined || to === undefined || from === to || from === ROOT_ID || to === ROOT_ID) continue;
    if (h.get(from)?.external || h.get(to)?.external) continue;
    const key = `${from}\u0000${to}`;
    const current = deps.get(key);
    if (current) {
      current.weight += edge.weight;
      if (!current.kinds.includes(edge.kind)) current.kinds.push(edge.kind);
    } else {
      const location = edge.locations[0];
      deps.set(key, { from, to, weight: edge.weight, kinds: [edge.kind], ...(location ? { location } : {}) });
    }
  }
  for (const d of deps.values()) d.kinds.sort();
  return { deps, packages };
}

const sortDeps = (list: DependencyChange[]): DependencyChange[] =>
  list.sort((a, b) => byId(a.from, b.from) || byId(a.to, b.to));

/** Membros de um ciclo a partir da chave "cycle:<pai>:<a>|<b>…". */
function cycleMembers(key: string, parent: string): string[] | undefined {
  const prefix = `cycle:${parent}:`;
  return key.startsWith(prefix) ? key.slice(prefix.length).split('|') : undefined;
}

/**
 * Um ciclo que ganhou ou perdeu membros muda de chave. Sem este casamento, ele apareceria
 * como "novo" e "resolvido" ao mesmo tempo. Ciclo que só encolheu não é piora; ciclo que
 * cresceu continua sendo piora (há dependência circular nova), com mensagem própria.
 */
function matchCycles(
  regressions: readonly KeyedFinding[],
  fixed: readonly BaselineEntry[],
  h: Hierarchy,
): { regressions: KeyedFinding[]; fixed: BaselineEntry[] } {
  const consumed = new Set<string>();
  const out: KeyedFinding[] = [];
  for (const f of regressions) {
    const parent = f.node ?? '';
    const members = cycleMembers(f.key, parent) ?? [];
    const old = fixed.find((e) => {
      if (consumed.has(e.key)) return false;
      const prev = cycleMembers(e.key, parent);
      return prev !== undefined && prev.some((m) => members.includes(m));
    });
    if (!old) {
      out.push(f);
      continue;
    }
    consumed.add(old.key);
    const prev = cycleMembers(old.key, parent) ?? [];
    const added = members.filter((m) => !prev.includes(m));
    if (added.length === 0) continue; // encolheu: melhora, não piora
    out.push({
      ...f,
      message: `Ciclo cresceu em ${parent}: de ${prev.length} para ${members.length} itens (entrou ${added.map((m) => h.label(m)).join(', ')})`,
    });
  }
  return { regressions: out, fixed: fixed.filter((e) => !consumed.has(e.key)) };
}

/** Aponta cada ciclo novo para a linha de uma dependência que não existia na base (onde o ciclo fechou). */
function pointCyclesAtNewEdges(
  regressions: KeyedFinding[],
  base: Model,
  h: Hierarchy,
  config: StructcraftConfig | undefined,
): void {
  if (regressions.length === 0) return;
  const filter = { includeTypeOnly: config?.analysis?.typeOnlyInCycles ?? false };
  const baseEdges = new Set(base.edges.map((e) => `${e.from}\u0000${e.to}`));
  const byKey = new Map(allCycles(h, filter).map((c) => [cycleKey(c), c]));
  for (const f of regressions) {
    const cycle = byKey.get(f.key);
    if (!cycle) continue;
    for (const agg of cycle.edges) {
      const leaf = agg.edgeIndexes
        .map((i) => h.model.edges[i])
        .find((e) => e !== undefined && !baseEdges.has(`${e.from}\u0000${e.to}`));
      const loc = leaf?.locations[0];
      if (loc) {
        f.location = loc;
        break;
      }
    }
  }
}

/** Compara base × head com a configuração do head. */
export function compareModels(
  base: Model,
  head: Model,
  config: StructcraftConfig | undefined,
): ModelComparison {
  const hb = new Hierarchy(base);
  const hh = new Hierarchy(head);

  const cmp = compareWithBaseline(structuralFindings(hh, config), toBaseline(structuralFindings(hb, config)));
  const pick = (kind: string) => cmp.regressions.filter((r) => r.kind === kind);
  const cycles = matchCycles(pick('cycle'), cmp.fixed, hh);
  pointCyclesAtNewEdges(cycles.regressions, base, hh, config);

  const db = folderDependencies(hb, config);
  const dh = folderDependencies(hh, config);
  const newDependencies = sortDeps([...dh.deps].filter(([k]) => !db.deps.has(k)).map(([, d]) => d));
  const removedDependencies = sortDeps([...db.deps].filter(([k]) => !dh.deps.has(k)).map(([, d]) => d));
  const label = (h: Hierarchy, id: string) => h.label(id);

  return {
    before: metrics(base, config),
    after: metrics(head, config),
    newCycles: cycles.regressions,
    newViolations: pick('rule-violation'),
    worseExcess: pick('excess'),
    fixed: cycles.fixed,
    newDependencies,
    removedDependencies,
    newPackages: [...dh.packages]
      .filter((p) => !db.packages.has(p))
      .map((p) => label(hh, p))
      .sort(byId),
    removedPackages: [...db.packages]
      .filter((p) => !dh.packages.has(p))
      .map((p) => label(hb, p))
      .sort(byId),
  };
}

/** Pioras que contam para o critério de falha escolhido. */
export function blockingCount(cmp: ModelComparison, failOn: FailOn): number {
  switch (failOn) {
    case 'none':
      return 0;
    case 'cycles':
      return cmp.newCycles.length;
    case 'violations':
      return cmp.newCycles.length + cmp.newViolations.length;
    case 'regressions':
      return cmp.newCycles.length + cmp.newViolations.length + cmp.worseExcess.length;
  }
}

/** Marcador invisível que identifica o comentário do StructCraft num PR (para atualizar em vez de duplicar). */
export const PR_COMMENT_MARKER = '<!-- structcraft:pr-report -->';

export interface MarkdownOptions {
  failOn: FailOn;
  /** Máximo de itens por lista (o resto vira "e mais N"). */
  maxItems?: number;
  /**
   * Prefixo para links de arquivo:linha, ex.: "https://github.com/dono/repo/blob/<sha>/".
   * O caminho relativo ao repo é anexado com "#L<linha>".
   */
  linkBase?: string;
}

/** Relatório em Markdown para comentário de PR/MR. Determinístico. */
export function comparisonMarkdown(cmp: ModelComparison, options: MarkdownOptions): string {
  const max = options.maxItems ?? 20;
  const repos = new Set(
    [...cmp.newCycles, ...cmp.newViolations, ...cmp.worseExcess]
      .map((f) => f.node)
      .concat(cmp.newDependencies.flatMap((d) => [d.from, d.to]))
      .filter((id): id is string => id !== undefined && id.includes(':'))
      .map((id) => id.slice(0, id.indexOf(':'))),
  );
  const singleRepo = repos.size <= 1;
  const show = (id: string): string => {
    const idx = id.indexOf(':');
    if (idx === -1) return `\`${id}\``;
    const path = id.slice(idx + 1);
    return `\`${singleRepo ? path || id.slice(0, idx) : id}\``;
  };
  const where = (loc: SourceLocation | undefined): string => {
    if (!loc) return '';
    const idx = loc.file.indexOf(':');
    const path = idx === -1 ? loc.file : loc.file.slice(idx + 1);
    const text = `${path}:${loc.line}`;
    return options.linkBase
      ? ` ([${text}](${options.linkBase}${path.split('/').map(encodeURIComponent).join('/')}#L${loc.line}))`
      : ` (\`${text}\`)`;
  };
  const cap = <T>(items: readonly T[], render: (item: T) => string): string[] => {
    const lines = items.slice(0, max).map(render);
    if (items.length > max) lines.push(`- … e mais ${items.length - max}`);
    return lines;
  };

  const blocking = blockingCount(cmp, options.failOn);
  const worse = cmp.newCycles.length + cmp.newViolations.length + cmp.worseExcess.length;
  const parts = [
    [cmp.newCycles.length, 'ciclo novo ou maior', 'ciclos novos ou maiores'],
    [cmp.newViolations.length, 'violação nova', 'violações novas'],
    [cmp.worseExcess.length, 'pasta com excesso maior', 'pastas com excesso maior'],
  ] as const;
  const summary = parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
    .join(', ');

  const out: string[] = [PR_COMMENT_MARKER, '## StructCraft: estrutura neste PR', ''];
  if (worse === 0) out.push('✅ Nenhuma piora estrutural.');
  else out.push(`${blocking > 0 ? '❌' : '⚠️'} ${summary}.`);
  if (blocking > 0) out.push('', `O check falha porque \`fail-on: ${options.failOn}\` está ativo.`);
  if (cmp.newDependencies.length > 0 || cmp.newPackages.length > 0) {
    const deps = cmp.newDependencies.length;
    const pkgs = cmp.newPackages.length;
    out.push(
      '',
      [
        deps > 0 ? `${deps} ${deps === 1 ? 'dependência nova' : 'dependências novas'} entre pastas` : '',
        pkgs > 0 ? `${pkgs} ${pkgs === 1 ? 'pacote externo novo' : 'pacotes externos novos'}` : '',
      ]
        .filter(Boolean)
        .join(' e ')
        .replace(/^./, (c) => c.toUpperCase()) + '.',
    );
  }

  const fmt = (n: number) => String(Math.round(n * 100) / 100);
  const delta = (b: number, a: number): string => {
    const d = Math.round((a - b) * 100) / 100;
    return d === 0 ? '0' : `${d > 0 ? '+' : ''}${d}`;
  };
  const row = (label: string, key: keyof ModelMetrics) =>
    `| ${label} | ${fmt(cmp.before[key])} | ${fmt(cmp.after[key])} | ${delta(cmp.before[key], cmp.after[key])} |`;
  out.push(
    '',
    '| Métrica | Base | PR | Δ |',
    '|---|--:|--:|--:|',
    row('Ciclos', 'cycles'),
    row('Itens em ciclos', 'nodesInCycles'),
    row('Violações de regra', 'violations'),
    row('Excesso total', 'excessTotal'),
    row('Arquivos', 'files'),
    row('Linhas', 'loc'),
    row('Dependências', 'edges'),
    row('Pacotes externos', 'packages'),
  );

  if (cmp.newCycles.length > 0)
    out.push(
      '',
      `### Ciclos novos ou maiores (${cmp.newCycles.length})`,
      '',
      ...cap(cmp.newCycles, (f) => `- ${f.message}${where(f.location)}`),
    );
  if (cmp.newViolations.length > 0)
    out.push(
      '',
      `### Violações novas (${cmp.newViolations.length})`,
      '',
      ...cap(cmp.newViolations, (f) => `- ${f.message}${where(f.location)}`),
    );
  if (cmp.worseExcess.length > 0)
    out.push(
      '',
      `### Excesso de complexidade maior (${cmp.worseExcess.length})`,
      '',
      ...cap(cmp.worseExcess, (f) => `- ${f.message}`),
    );

  if (cmp.newDependencies.length > 0 || cmp.newPackages.length > 0) {
    out.push(
      '',
      '<details>',
      `<summary>Dependências novas (${cmp.newDependencies.length + cmp.newPackages.length})</summary>`,
      '',
    );
    out.push(
      ...cap(
        cmp.newDependencies,
        (d) =>
          `- ${show(d.from)} → ${show(d.to)} · ${d.weight} ${d.weight === 1 ? 'uso' : 'usos'} [${d.kinds.join(', ')}]${where(d.location)}`,
      ),
    );
    if (cmp.newPackages.length > 0)
      out.push(`- Pacotes: ${cmp.newPackages.map((p) => `\`${p}\``).join(', ')}`);
    out.push('', '</details>');
  }
  if (cmp.fixed.length > 0)
    out.push(
      '',
      '<details>',
      `<summary>Resolvidos neste PR (${cmp.fixed.length})</summary>`,
      '',
      ...cap(cmp.fixed, (f) => `- ${f.message}`),
      '',
      '</details>',
    );
  if (cmp.removedDependencies.length > 0 || cmp.removedPackages.length > 0) {
    const n = cmp.removedDependencies.length;
    out.push(
      '',
      `<sub>Removidas: ${n} ${n === 1 ? 'dependência' : 'dependências'} entre pastas${cmp.removedPackages.length > 0 ? `, pacotes ${cmp.removedPackages.map((p) => `\`${p}\``).join(', ')}` : ''}.</sub>`,
    );
  }
  out.push('');
  return out.join('\n');
}
