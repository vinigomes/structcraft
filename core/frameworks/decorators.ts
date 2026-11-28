import { Node, SyntaxKind, type SourceFile } from 'ts-morph';

import type { EdgeKind } from '../model/types.js';
import { collectIdentifiers } from '../extract/symbols.js';
import type { ExtractContext, RawEdge } from './types.js';

/** Mapa decorator → propriedade do objeto de configuração → tipo de aresta. */
export type DecoratorMap = Record<string, Record<string, EdgeKind>>;

/** Nome local do decorator, se ele foi importado de um módulo aceito por `isFrameworkModule`. */
export function frameworkDecoratorName(
  sf: SourceFile,
  ctx: ExtractContext,
  localName: string,
  isFrameworkModule: (specifier: string) => boolean,
): string | undefined {
  const binding = ctx.symbols.bindings(sf).get(localName);
  if (!binding || !isFrameworkModule(binding.specifier)) return undefined;
  return binding.imported;
}

export function identifierEdges(
  sf: SourceFile,
  ctx: ExtractContext,
  identifiers: Node[],
  kind: EdgeKind,
): RawEdge[] {
  const edges: RawEdge[] = [];
  for (const id of identifiers) {
    if (!Node.isIdentifier(id)) continue;
    const target = ctx.symbols.resolveIdentifier(sf, id.getText());
    if (!target || target.kind === 'unresolved') continue;
    edges.push({ fromFile: sf.getFilePath(), target, kind, line: id.getStartLineNumber() });
  }
  return edges;
}

/** Extrai arestas das propriedades de decorators de configuração (@Component({ injects: [...] }) etc.). */
export function decoratorConfigEdges(
  sf: SourceFile,
  ctx: ExtractContext,
  map: DecoratorMap,
  isFrameworkModule: (specifier: string) => boolean,
): RawEdge[] {
  const edges: RawEdge[] = [];
  for (const decorator of sf.getDescendantsOfKind(SyntaxKind.Decorator)) {
    const call = decorator.getCallExpression();
    if (!call) continue;
    const callee = call.getExpression();
    if (!Node.isIdentifier(callee)) continue;
    const imported = frameworkDecoratorName(sf, ctx, callee.getText(), isFrameworkModule);
    const props = imported ? map[imported] : undefined;
    if (!props) continue;
    const arg = call.getArguments()[0];
    if (!arg || !Node.isObjectLiteralExpression(arg)) continue;
    for (const prop of arg.getProperties()) {
      if (!Node.isPropertyAssignment(prop)) continue;
      const kind = props[prop.getName()];
      if (!kind) continue;
      edges.push(...identifierEdges(sf, ctx, collectIdentifiers(prop.getInitializer()), kind));
    }
  }
  return edges;
}
