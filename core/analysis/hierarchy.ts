import { ROOT_ID, type Model, type ModelEdge, type ModelNode, type EdgeKind } from '../model/types.js';

const LEAF_KINDS = new Set(['file', 'package', 'symbol']);

/** Índice da hierarquia do modelo: pais, filhos, folhas e caminhos. Puro, roda no navegador. */
export class Hierarchy {
  readonly nodes = new Map<string, ModelNode>();
  private readonly children = new Map<string, string[]>();
  private readonly leafCache = new Map<string, string[]>();

  constructor(readonly model: Model) {
    for (const node of model.nodes) {
      this.nodes.set(node.id, node);
      if (node.parent !== undefined) {
        const list = this.children.get(node.parent);
        if (list) list.push(node.id);
        else this.children.set(node.parent, [node.id]);
      }
    }
    for (const list of this.children.values()) list.sort();
  }

  get root(): string {
    return ROOT_ID;
  }

  get(id: string): ModelNode | undefined {
    return this.nodes.get(id);
  }

  childrenOf(id: string): readonly string[] {
    return this.children.get(id) ?? [];
  }

  parentOf(id: string): string | undefined {
    return this.nodes.get(id)?.parent;
  }

  isComposite(id: string): boolean {
    return this.childrenOf(id).length > 0;
  }

  /** Nó folha: arquivo, pacote, símbolo — ou qualquer nó sem filhos (ex.: submodule em modo boundary). */
  isLeaf(id: string): boolean {
    const node = this.nodes.get(id);
    return node !== undefined && (LEAF_KINDS.has(node.kind) || !this.isComposite(id));
  }

  /** Ancestrais, do pai até a raiz. */
  ancestors(id: string): string[] {
    const out: string[] = [];
    let current = this.parentOf(id);
    while (current !== undefined) {
      out.push(current);
      current = this.parentOf(current);
    }
    return out;
  }

  depth(id: string): number {
    return this.ancestors(id).length;
  }

  isAncestorOrSelf(ancestor: string, id: string): boolean {
    let current: string | undefined = id;
    while (current !== undefined) {
      if (current === ancestor) return true;
      current = this.parentOf(current);
    }
    return false;
  }

  /** Filho direto de `parent` que contém `id` (ou undefined se `id` não está sob `parent`). */
  childUnder(parent: string, id: string): string | undefined {
    let current: string | undefined = id;
    while (current !== undefined) {
      const p = this.parentOf(current);
      if (p === parent) return current;
      current = p;
    }
    return undefined;
  }

  /** Folhas sob um nó (inclui o próprio nó se for folha). */
  leaves(id: string): readonly string[] {
    const cached = this.leafCache.get(id);
    if (cached) return cached;
    const out: string[] = [];
    const stack = [id];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      const kids = this.childrenOf(current);
      if (kids.length === 0 || LEAF_KINDS.has(this.nodes.get(current)?.kind ?? '')) out.push(current);
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i] as string);
    }
    out.sort();
    this.leafCache.set(id, out);
    return out;
  }

  /** Caminho relativo ao repo (usado por globs): "src/a.ts". Pacotes: "npm:nome". */
  pathOf(id: string): string {
    if (id.startsWith('npm:')) return id;
    const idx = id.indexOf(':');
    return idx === -1 ? '' : id.slice(idx + 1);
  }

  repoOf(id: string): string {
    const idx = id.indexOf(':');
    return idx === -1 ? id : id.slice(0, idx);
  }

  /** Nome legível curto para exibição. */
  label(id: string): string {
    return this.nodes.get(id)?.name ?? id;
  }
}

export interface EdgeFilter {
  /** Tipos de aresta a considerar; padrão: todos. */
  kinds?: readonly EdgeKind[];
  /** Arestas type-only entram? Padrão: true (análises estruturais passam false). */
  includeTypeOnly?: boolean;
}

export function edgeMatches(edge: ModelEdge, filter: EdgeFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.includeTypeOnly === false && edge.kind === 'type-only') return false;
  if (filter.kinds && !filter.kinds.includes(edge.kind)) return false;
  return true;
}
