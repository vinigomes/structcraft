import { z } from 'zod';

import type { StructcraftConfig } from '../model/config.js';
import type { Model, ModelEdge, ModelNode } from '../model/types.js';
import { allCycles } from './cycles.js';
import { computeExcess } from './excess.js';
import { Hierarchy } from './hierarchy.js';
import { checkRules, effectiveRules } from './rules.js';

/**
 * Simulação (what-if) sobre um modelo virtual (SPEC §6.6). Puro: roda no CLI, no MCP e na UI.
 * Na granularidade de arquivo, "extrair" significa mover arquivos para uma pasta nova.
 */
export const actionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('move'),
    node: z.string(),
    to: z.string().describe('Pasta de destino (criada se não existir)'),
  }),
  z.object({ type: z.literal('rename'), node: z.string(), name: z.string().min(1) }),
  z.object({
    type: z.literal('merge'),
    node: z.string().describe('Pasta de origem'),
    into: z.string().describe('Pasta de destino'),
  }),
  z.object({
    type: z.literal('extract'),
    nodes: z.array(z.string()).min(1),
    to: z.string().describe('Nova pasta'),
  }),
  z.object({
    type: z.literal('cut'),
    from: z.string(),
    to: z.string().describe('Remove as dependências from → to'),
  }),
]);

export type SimAction = z.infer<typeof actionSchema>;

export interface ActionResult {
  action: SimAction;
  ok: boolean;
  error?: string;
}

class SimError extends Error {}

/** Aplica ações em sequência; ações inválidas são registradas e puladas. */
export function applyActions(
  model: Model,
  actions: readonly SimAction[],
): { model: Model; results: ActionResult[] } {
  let current = cloneModel(model);
  const results: ActionResult[] = [];
  for (const action of actions) {
    try {
      current = applyOne(current, action);
      results.push({ action, ok: true });
    } catch (error) {
      if (!(error instanceof SimError)) throw error;
      results.push({ action, ok: false, error: error.message });
    }
  }
  return { model: current, results };
}

function cloneModel(model: Model): Model {
  return {
    ...model,
    nodes: model.nodes.map((n) => ({ ...n })),
    edges: model.edges.map((e) => ({ ...e, locations: [...e.locations] })),
    findings: [...model.findings],
  };
}

function applyOne(model: Model, action: SimAction): Model {
  const h = new Hierarchy(model);
  const need = (id: string, what: string): ModelNode => {
    const node = h.get(id);
    if (!node) throw new SimError(`${what} não encontrado: ${id}`);
    if (node.external) throw new SimError(`Não é possível alterar nó externo: ${id}`);
    return node;
  };

  switch (action.type) {
    case 'move': {
      const node = need(action.node, 'Nó');
      if (node.kind === 'repo' || node.kind === 'workspace')
        throw new SimError('Repos não podem ser movidos');
      const target = ensureFolderPath(model, h, action.to);
      if (h.isAncestorOrSelf(action.node, target.id))
        throw new SimError('Não dá para mover um nó para dentro dele mesmo');
      return relocate(model, h, action.node, target.id, node.name);
    }
    case 'rename': {
      const node = need(action.node, 'Nó');
      if (node.kind === 'workspace' || node.kind === 'repo')
        throw new SimError('Workspace e repos não podem ser renomeados');
      if (action.name.includes('/')) throw new SimError('Nome não pode conter "/"');
      return relocate(model, h, action.node, node.parent ?? h.root, action.name);
    }
    case 'merge': {
      need(action.node, 'Pasta de origem');
      const into = need(action.into, 'Pasta de destino');
      if (into.kind === 'file') throw new SimError('Destino do merge precisa ser pasta');
      if (h.isAncestorOrSelf(action.node, action.into)) throw new SimError('Destino está dentro da origem');
      let m = model;
      for (const child of h.childrenOf(action.node)) {
        const hh = new Hierarchy(m);
        m = relocate(m, hh, child, action.into, hh.get(child)?.name ?? child);
      }
      return { ...m, nodes: m.nodes.filter((n) => n.id !== action.node) };
    }
    case 'extract': {
      let m = model;
      for (const id of action.nodes) need(id, 'Nó');
      for (const id of action.nodes) {
        const hh = new Hierarchy(m);
        const target = ensureFolderPath(m, hh, action.to);
        m = relocate(m, new Hierarchy(m), id, target.id, hh.get(id)?.name ?? id);
      }
      return m;
    }
    case 'cut': {
      need(action.from, 'Origem');
      if (!h.get(action.to)) throw new SimError(`Destino não encontrado: ${action.to}`);
      const from = new Set(h.leaves(action.from));
      const to = new Set(h.leaves(action.to));
      const edges = model.edges.filter((e) => !(from.has(e.from) && to.has(e.to)));
      if (edges.length === model.edges.length)
        throw new SimError('Não há dependências para cortar entre esses nós');
      return { ...model, edges };
    }
  }
}

/** Garante que a pasta `id` exista (criando a cadeia dentro do repo) e a devolve. */
function ensureFolderPath(model: Model, h: Hierarchy, id: string): ModelNode {
  const existing = h.get(id);
  if (existing) {
    if (existing.kind === 'file' || existing.external) throw new SimError(`Destino não é pasta: ${id}`);
    return existing;
  }
  const idx = id.indexOf(':');
  if (idx === -1) throw new SimError(`Destino inválido: ${id} (use <repo>:<caminho>)`);
  const repo = id.slice(0, idx);
  if (!h.get(repo)) throw new SimError(`Repo não encontrado: ${repo}`);
  const parts = id
    .slice(idx + 1)
    .split('/')
    .filter(Boolean);
  let parent = repo;
  let path = '';
  for (const part of parts) {
    path = path ? `${path}/${part}` : part;
    const folderId = `${repo}:${path}`;
    if (!model.nodes.some((n) => n.id === folderId)) {
      model.nodes.push({ id: folderId, kind: 'folder', name: part, parent, origin: 'local' });
    }
    parent = folderId;
  }
  const created = model.nodes.find((n) => n.id === id);
  if (!created) throw new SimError(`Falha ao criar ${id}`);
  return created;
}

/** Move/renomeia `nodeId` (com descendentes) para baixo de `newParent` com `newName`, remapeando IDs. */
function relocate(model: Model, h: Hierarchy, nodeId: string, newParent: string, newName: string): Model {
  const parentPath = h.pathOf(newParent);
  const repo = h.repoOf(newParent);
  const newId = `${repo}:${parentPath ? `${parentPath}/` : ''}${newName}`;
  if (newId === nodeId) return model;
  if (h.get(newId)) throw new SimError(`Já existe um nó em ${newId}`);

  const mapping = new Map<string, string>();
  const subtree = [nodeId, ...descendants(h, nodeId)];
  for (const id of subtree) mapping.set(id, id === nodeId ? newId : newId + id.slice(nodeId.length));
  const remap = (id: string) => mapping.get(id) ?? id;

  const nodes = model.nodes.map((n) => {
    if (!mapping.has(n.id)) return n;
    const moved: ModelNode = {
      ...n,
      id: remap(n.id),
      parent: n.id === nodeId ? newParent : remap(n.parent ?? ''),
    };
    if (n.id === nodeId) moved.name = newName;
    return moved;
  });
  const edges: ModelEdge[] = mergeEdges(
    model.edges.map((e) => ({
      ...e,
      from: remap(e.from),
      to: remap(e.to),
      locations: e.locations.map((l) => ({ ...l, file: remap(l.file) })),
    })),
  );
  return { ...model, nodes: nodes.sort((a, b) => (a.id < b.id ? -1 : 1)), edges };
}

function descendants(h: Hierarchy, id: string): string[] {
  const out: string[] = [];
  const stack = [...h.childrenOf(id)];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    out.push(current);
    stack.push(...h.childrenOf(current));
  }
  return out;
}

function mergeEdges(edges: ModelEdge[]): ModelEdge[] {
  const map = new Map<string, ModelEdge>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    const key = `${e.from}\u0000${e.to}\u0000${e.kind}`;
    const existing = map.get(key);
    if (existing) {
      existing.weight += e.weight;
      existing.locations.push(...e.locations);
    } else map.set(key, { ...e, locations: [...e.locations] });
  }
  return [...map.values()].sort((a, b) =>
    a.from < b.from
      ? -1
      : a.from > b.from
        ? 1
        : a.to < b.to
          ? -1
          : a.to > b.to
            ? 1
            : a.kind < b.kind
              ? -1
              : 1,
  );
}

export interface StructureSummary {
  cycles: number;
  nodesInCycles: number;
  violations: number;
  excessTotal: number;
}

export function summarize(model: Model, config: StructcraftConfig | undefined): StructureSummary {
  const h = new Hierarchy(model);
  const filter = { includeTypeOnly: config?.analysis?.typeOnlyInCycles ?? false };
  const cycles = allCycles(h, filter);
  const excess = computeExcess(h, config?.excess ?? {}, filter);
  return {
    cycles: cycles.length,
    nodesInCycles: cycles.reduce((s, c) => s + c.members.length, 0),
    violations: checkRules(h, effectiveRules(config)).length,
    excessTotal: Math.round(excess.reduce((s, e) => s + e.excess, 0) * 100) / 100,
  };
}

/** Plano legível das ações aplicadas (para executar manualmente ou por agente). */
export function planMarkdown(
  results: readonly ActionResult[],
  before: StructureSummary,
  after: StructureSummary,
): string {
  const describe = (a: SimAction): string => {
    switch (a.type) {
      case 'move':
        return `Mover \`${a.node}\` para \`${a.to}\``;
      case 'rename':
        return `Renomear \`${a.node}\` para \`${a.name}\``;
      case 'merge':
        return `Mesclar o conteúdo de \`${a.node}\` em \`${a.into}\``;
      case 'extract':
        return `Extrair ${a.nodes.map((n) => `\`${n}\``).join(', ')} para \`${a.to}\``;
      case 'cut':
        return `Remover as dependências de \`${a.from}\` para \`${a.to}\``;
    }
  };
  const delta = (label: string, b: number, a: number) =>
    `| ${label} | ${b} | ${a} | ${a - b > 0 ? '+' : ''}${Math.round((a - b) * 100) / 100} |`;
  return [
    '# Plano de refatoração (StructCraft)',
    '',
    ...results.map(
      (r, i) =>
        `${i + 1}. ${r.ok ? '' : '~~'}${describe(r.action)}${r.ok ? '' : `~~ — ignorada: ${r.error ?? ''}`}`,
    ),
    '',
    '| Métrica | Antes | Depois | Δ |',
    '|---|---|---|---|',
    delta('Ciclos', before.cycles, after.cycles),
    delta('Nós em ciclos', before.nodesInCycles, after.nodesInCycles),
    delta('Violações de regra', before.violations, after.violations),
    delta('Excesso total', before.excessTotal, after.excessTotal),
    '',
  ].join('\n');
}
