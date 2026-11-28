import { useEffect, useMemo, useRef, useState } from 'react';

import type { Hierarchy } from '../../../core/analysis/hierarchy.js';

interface Props {
  h: Hierarchy;
  onPick: (id: string) => void;
  onClose: () => void;
}

const KIND_LABEL: Record<string, string> = {
  file: 'arquivo',
  folder: 'pasta',
  repo: 'repo',
  submodule: 'submodule',
  package: 'pacote',
  workspace: 'workspace',
  symbol: 'símbolo',
};

/** Busca por nome (Ctrl+K): subsequência no caminho, priorizando acerto no nome. */
export function Search({ h, onPick, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const scored: { id: string; score: number }[] = [];
    for (const node of h.nodes.values()) {
      if (node.kind === 'workspace') continue;
      const name = node.name.toLowerCase();
      const id = node.id.toLowerCase();
      let score = -1;
      if (name === q) score = 100;
      else if (name.startsWith(q)) score = 80;
      else if (name.includes(q)) score = 60;
      else if (id.includes(q)) score = 40;
      else if (isSubsequence(q, id)) score = 10;
      if (score >= 0) scored.push({ id: node.id, score: score - id.length / 1000 });
    }
    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, 50)
      .map((s) => s.id);
  }, [h, query]);

  return (
    <div className="overlay" onClick={onClose} role="presentation">
      <div
        className="palette"
        role="dialog"
        aria-label="Buscar"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        <input
          ref={inputRef}
          value={query}
          placeholder="Buscar arquivo, pasta ou pacote"
          aria-label="Buscar"
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') setActive((a) => Math.min(results.length - 1, a + 1));
            if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
            if (e.key === 'Enter' && results[active]) onPick(results[active]);
          }}
        />
        <ul role="listbox">
          {results.map((id, i) => (
            <li
              key={id}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => {
                setActive(i);
              }}
              onClick={() => {
                onPick(id);
              }}
            >
              <span className="kind">{KIND_LABEL[h.get(id)?.kind ?? ''] ?? ''}</span>
              <span style={{ overflowWrap: 'anywhere' }}>{id}</span>
            </li>
          ))}
          {query && results.length === 0 && <li className="muted">Nada encontrado para "{query}".</li>}
        </ul>
      </div>
    </div>
  );
}

function isSubsequence(q: string, s: string): boolean {
  let i = 0;
  for (const ch of s) if (ch === q[i]) i++;
  return i === q.length;
}
