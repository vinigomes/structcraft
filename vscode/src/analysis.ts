import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRegistry } from '../../core/commands/index.js';
import { scanWorkspace } from '../../core/extract/scan.js';
import type { UiPayload } from '../../core/model/payload.js';
import type { Finding, SourceLocation } from '../../core/model/types.js';
import { buildPayload } from '../../core/report/html.js';
import { stableStringify } from '../../core/serialize.js';

/**
 * Análise que a extensão consome. Roda fora do processo da extensão (worker_threads) e não
 * conhece a API do VS Code: só o núcleo do structcraft, pelos mesmos comandos do CLI e do MCP.
 */

export interface CutEdge {
  from: string;
  to: string;
  weight: number;
  locations: SourceLocation[];
}

export interface Cycle {
  parent: string;
  members: string[];
  cut: CutEdge[];
}

export interface Violation {
  rule: string;
  message: string;
  from: string;
  to: string;
  locations: SourceLocation[];
}

export interface ExcessEntry {
  node: string;
  excess: number;
}

export interface AnalysisResult {
  /** Pasta (ou structcraft.yml) analisada, absoluta. */
  target: string;
  /** Nome do repo → pasta absoluta, para converter "<repo>:<caminho>" em arquivo. */
  roots: Record<string, string>;
  cycles: Cycle[];
  violations: Violation[];
  usingDefaultRules: boolean;
  excess: ExcessEntry[];
  /** Achados da extração (erro de parse, alias divergente, credencial em config…). */
  findings: Finding[];
  files: number;
  edges: number;
  /** O que a interface (matriz, mapa nivelado, achados) recebe. */
  payload: UiPayload;
  durationMs: number;
}

interface CyclesOutput {
  cycles: { parent: string; members: string[]; cut: CutEdge[] }[];
}

interface RulesOutput {
  usingDefaults: boolean;
  violations: Violation[];
}

interface ExcessOutput {
  entries: ExcessEntry[];
}

export async function analyze(target: string): Promise<AnalysisResult> {
  const started = Date.now();
  // Varre uma vez só; os comandos reaproveitam o modelo salvo em um arquivo temporário.
  const { model, workspace, roots } = scanWorkspace(target);
  const dir = mkdtempSync(join(tmpdir(), 'structcraft-vscode-'));
  const modelPath = join(dir, 'model.json');
  try {
    writeFileSync(modelPath, stableStringify(model));
    const registry = createRegistry();
    const ctx = { cwd: target };
    const input = { path: target, model: modelPath };
    const cycles = (await registry.invoke('cycles', input, ctx)) as CyclesOutput;
    const rules = (await registry.invoke('rules-check', input, ctx)) as RulesOutput;
    const excess = (await registry.invoke('excess', { ...input, limit: 5 }, ctx)) as ExcessOutput;

    return {
      target,
      roots,
      cycles: cycles.cycles.map((c) => ({ parent: c.parent, members: c.members, cut: c.cut })),
      violations: rules.violations.map((v) => ({
        rule: v.rule,
        message: v.message,
        from: v.from,
        to: v.to,
        locations: v.locations,
      })),
      usingDefaultRules: rules.usingDefaults,
      excess: excess.entries.map((e) => ({ node: e.node, excess: e.excess })),
      findings: model.findings,
      files: model.nodes.filter((n) => n.kind === 'file').length,
      edges: model.edges.length,
      payload: buildPayload(model, workspace.config, 'live'),
      durationMs: Date.now() - started,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
