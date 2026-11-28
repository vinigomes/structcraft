import { memo, useState } from 'react';

import type { Hierarchy } from '../../../core/analysis/hierarchy.js';

interface Props {
  h: Hierarchy;
  tangled: ReadonlySet<string>;
  selected: string | undefined;
  open: ReadonlySet<string>;
  showExternal: boolean;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}

/** Árvore de navegação (repo → pastas → arquivos). Ponto vermelho = participa de algum ciclo. */
export const Tree = memo(function Tree(props: Props) {
  const { h } = props;
  return (
    <ul className="tree" role="tree" aria-label="Estrutura do código">
      {h
        .childrenOf(h.root)
        .filter((id) => props.showExternal || !h.get(id)?.external)
        .map((id) => (
          <TreeNode key={id} id={id} depth={0} {...props} />
        ))}
    </ul>
  );
});

function TreeNode(props: Props & { id: string; depth: number }) {
  const { h, id, depth, open, selected, tangled } = props;
  const node = h.get(id);
  const [limit, setLimit] = useState(200);
  if (!node) return null;
  const kids = h.childrenOf(id);
  const isOpen = open.has(id);
  const files = node.kind === 'file' ? undefined : h.leaves(id).length;
  return (
    <li role="treeitem" aria-expanded={kids.length > 0 ? isOpen : undefined} aria-selected={selected === id}>
      <div
        className={`tree-row kind-${node.kind}${selected === id ? ' selected' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => {
          props.onSelect(id);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') props.onSelect(id);
          if (e.key === 'ArrowRight' && !isOpen && kids.length > 0) props.onToggle(id);
          if (e.key === 'ArrowLeft' && isOpen) props.onToggle(id);
        }}
        tabIndex={0}
        title={id}
      >
        {kids.length > 0 ? (
          <button
            type="button"
            className="caret"
            aria-label={isOpen ? 'Recolher' : 'Expandir'}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggle(id);
            }}
          >
            {isOpen ? '▾' : '▸'}
          </button>
        ) : (
          <span className="caret" />
        )}
        <span className="tree-name">{node.name}</span>
        {tangled.has(id) && <span className="badge-cycle" title="Participa de um ciclo" />}
        <span className="tree-meta">{node.kind === 'file' ? (node.loc ?? '') : files}</span>
      </div>
      {isOpen && kids.length > 0 && (
        <ul role="group" className="tree">
          {kids.slice(0, limit).map((k) => (
            <TreeNode key={k} {...props} id={k} depth={depth + 1} />
          ))}
          {kids.length > limit && (
            <li>
              <button
                type="button"
                className="link"
                style={{ paddingLeft: 30 + depth * 14 }}
                onClick={() => {
                  setLimit(limit + 500);
                }}
              >
                Mostrar mais {kids.length - limit}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
