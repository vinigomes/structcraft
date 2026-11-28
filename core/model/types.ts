/**
 * Modelo de dados do StructCraft (SPEC §4.3).
 * Este arquivo não pode importar nada de Node: ele também roda no navegador (UI e relatório).
 */

export type NodeKind = 'workspace' | 'repo' | 'submodule' | 'package' | 'folder' | 'file' | 'symbol';

export type NodeOrigin = 'local' | 'submodule' | 'internal-package' | 'third-party';

export interface ModelNode {
  /** Estável: "<repo>:<caminho-relativo>[#<símbolo>]", sempre com "/". */
  id: string;
  kind: NodeKind;
  name: string;
  parent?: string;
  external?: boolean;
  origin?: NodeOrigin;
  loc?: number;
}

export type EdgeKind =
  | 'import'
  | 'require'
  | 'dynamic-import'
  | 're-export'
  | 'type-only'
  | 'di-inject'
  | 'di-provide'
  | 'module-import'
  | 'route-child'
  | 'extends'
  | 'implements'
  | 'call'
  | 'instantiate';

export const EDGE_KINDS: readonly EdgeKind[] = [
  'import',
  'require',
  'dynamic-import',
  're-export',
  'type-only',
  'di-inject',
  'di-provide',
  'module-import',
  'route-child',
  'extends',
  'implements',
  'call',
  'instantiate',
];

export interface SourceLocation {
  file: string;
  line: number;
}

export interface ModelEdge {
  /** Sempre entre nós folha (file, package ou symbol). */
  from: string;
  to: string;
  kind: EdgeKind;
  weight: number;
  locations: SourceLocation[];
}

export type FindingKind =
  | 'parse-error'
  | 'alias-mismatch'
  | 'unresolved-import'
  | 'credential-in-config'
  | 'cycle'
  | 'rule-violation'
  | 'excess';

export type Severity = 'info' | 'warning' | 'error';

export interface Finding {
  kind: FindingKind;
  severity: Severity;
  message: string;
  /** Nó relacionado (quando houver). */
  node?: string;
  location?: SourceLocation;
}

export interface Model {
  schemaVersion: 1;
  workspace: string;
  nodes: ModelNode[];
  edges: ModelEdge[];
  /** Achados da extração (análises geram os seus sob demanda). */
  findings: Finding[];
}

export const ROOT_ID = '@workspace';
