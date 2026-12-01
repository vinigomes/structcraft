import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import type { AnalysisResult } from './analysis.js';

/**
 * Converte o resultado da análise em avisos por arquivo:linha.
 * Puro (sem a API do VS Code) para poder ser testado com vitest.
 */

export type Level = 'error' | 'warning' | 'information' | 'hint';

export interface DiagnosticOptions {
  cycles: Level;
  rules: Level;
  /** Inclui achados da extração (parse, alias divergente, credencial em config). */
  extraction: boolean;
}

export interface FileDiagnostic {
  /** Caminho absoluto do arquivo. */
  file: string;
  /** Linha 1-based, como no modelo. */
  line: number;
  level: Level;
  /** Tipo do achado (vai no campo "code" do aviso). */
  code: string;
  message: string;
}

export const DEFAULT_OPTIONS: DiagnosticOptions = { cycles: 'warning', rules: 'warning', extraction: true };

/** Converte "<repo>:<caminho>" em caminho absoluto, garantindo que fica dentro do repo. */
export function resolveFileId(roots: Record<string, string>, fileId: string): string | undefined {
  const idx = fileId.indexOf(':');
  if (idx <= 0) return undefined;
  const root = roots[fileId.slice(0, idx)];
  if (!root) return undefined;
  const abs = resolve(root, fileId.slice(idx + 1));
  const rel = relative(root, abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return existsSync(abs) ? abs : undefined;
}

/** Nome curto de um nó para mensagens: o último segmento do caminho. */
export function shortLabel(id: string): string {
  const path = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
  const last = path.split('/').filter(Boolean).pop();
  return last ?? id;
}

const FINDING_LEVEL: Record<string, Level> = { error: 'error', warning: 'warning', info: 'information' };

export function toDiagnostics(
  result: Pick<AnalysisResult, 'roots' | 'cycles' | 'violations' | 'findings'>,
  options: DiagnosticOptions = DEFAULT_OPTIONS,
): FileDiagnostic[] {
  const out: FileDiagnostic[] = [];
  const seen = new Set<string>();
  const push = (fileId: string, line: number, level: Level, code: string, message: string) => {
    const file = resolveFileId(result.roots, fileId);
    if (!file) return;
    const key = `${file}\u0000${String(line)}\u0000${code}\u0000${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ file, line: Math.max(1, line), level, code, message });
  };

  for (const cycle of result.cycles) {
    const members = cycle.members.map(shortLabel);
    const list = members.length > 6 ? `${members.slice(0, 6).join(', ')}…` : members.join(', ');
    for (const edge of cycle.cut) {
      const message =
        `Esta dependência fecha um ciclo entre ${cycle.members.length} itens em ${cycle.parent} (${list}). ` +
        `Corte sugerido: ${edge.from} → ${edge.to}.`;
      for (const loc of edge.locations) push(loc.file, loc.line, options.cycles, 'cycle', message);
    }
  }

  for (const v of result.violations) {
    const message = `${v.message}: ${v.from} → ${v.to}`;
    for (const loc of v.locations) push(loc.file, loc.line, options.rules, 'rule-violation', message);
  }

  if (options.extraction) {
    for (const f of result.findings) {
      if (!f.location) continue;
      push(f.location.file, f.location.line, FINDING_LEVEL[f.severity] ?? 'information', f.kind, f.message);
    }
  }

  return out.sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.message < b.message ? -1 : 1),
  );
}

/** Uma linha para a barra de status. */
export function summary(result: Pick<AnalysisResult, 'cycles' | 'violations'>): string {
  return summaryOf(result.cycles.length, result.violations.length);
}

export function summaryOf(cycles: number, violations: number): string {
  if (cycles === 0 && violations === 0) return 'sem ciclos nem violações';
  const parts: string[] = [];
  if (cycles > 0) parts.push(`${String(cycles)} ${cycles === 1 ? 'ciclo' : 'ciclos'}`);
  if (violations > 0) parts.push(`${String(violations)} ${violations === 1 ? 'violação' : 'violações'}`);
  return parts.join(' · ');
}
