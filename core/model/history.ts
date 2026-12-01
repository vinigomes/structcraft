/**
 * Série de métricas ao longo dos commits (`structcraft history`).
 * Só tipos, sem dependências de Node: também vai para a UI dentro do payload.
 */

export interface HistoryMetrics {
  /** Arquivos do código analisado (sem pacotes externos). */
  files: number;
  /** Dependências entre arquivos do código analisado (arestas folha, sem pacotes externos). */
  dependencies: number;
  /** Ciclos em todos os níveis da hierarquia. */
  cycles: number;
  /** Soma dos membros de todos os ciclos. */
  nodesInCycles: number;
  /** Membros do maior ciclo. */
  largestCycle: number;
  /** Violações das regras de arquitetura. */
  violations: number;
  /** Soma do excesso de complexidade de todos os nós compostos. */
  excessTotal: number;
  /** Maior excesso de um único nó. */
  excessMax: number;
}

export interface HistoryPoint {
  sha: string;
  /** Data do commit (committer), ISO 8601. */
  date: string;
  subject: string;
  metrics: HistoryMetrics;
}

export interface HistorySeries {
  schemaVersion: 1;
  workspace: string;
  /** Faixa pedida ao git (ex.: "HEAD", "v1.0..main"). */
  range: string;
  /** Do mais antigo para o mais novo. */
  points: HistoryPoint[];
}
