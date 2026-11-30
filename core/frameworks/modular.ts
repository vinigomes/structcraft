import { Node, SyntaxKind, type SourceFile } from 'ts-morph';

import { collectIdentifiers } from './identifiers.js';
import {
  decoratorConfigEdges,
  frameworkDecoratorName,
  identifierEdges,
  type DecoratorMap,
} from './decorators.js';
import type { ExtractContext, FrameworkExtractor, RawEdge } from './types.js';

/**
 * Padrão de DI por decorators de pacotes terminados em `/modular` (ex.: `@empresa/modular`):
 * `@Bootstrap({ provides, imports })`, `@Component({ injects })`, `Router.module([{ resolver, children, middlewares }])`.
 * As dependências vêm dos decorators, não dos tipos do construtor (que muitas vezes nem existem).
 */
const isModularModule = (specifier: string): boolean => /(^|\/|@[^/]+\/)modular(\/|$)/.test(specifier);

const DECORATORS: DecoratorMap = {
  Bootstrap: { provides: 'di-provide', imports: 'module-import', injects: 'di-inject' },
  Module: { provides: 'di-provide', imports: 'module-import', injects: 'di-inject' },
  Component: { injects: 'di-inject', provides: 'di-provide', imports: 'module-import' },
  Injectable: { injects: 'di-inject' },
};

export const modularExtractor: FrameworkExtractor = {
  id: 'modular',
  detect: (sf, ctx) => [...ctx.symbols.bindings(sf).values()].some((b) => isModularModule(b.specifier)),
  extract(sf, ctx) {
    return [...decoratorConfigEdges(sf, ctx, DECORATORS, isModularModule), ...routerEdges(sf, ctx)];
  },
};

function routerEdges(sf: SourceFile, ctx: ExtractContext): RawEdge[] {
  const edges: RawEdge[] = [];
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'module') continue;
    const owner = callee.getExpression();
    if (!Node.isIdentifier(owner)) continue;
    if (!frameworkDecoratorName(sf, ctx, owner.getText(), isModularModule)) continue;
    const routes = call.getArguments()[0];
    if (!routes || !Node.isArrayLiteralExpression(routes)) continue;
    for (const route of routes.getElements()) visitRoute(route, sf, ctx, edges);
  }
  return edges;
}

function visitRoute(route: Node, sf: SourceFile, ctx: ExtractContext, edges: RawEdge[]): void {
  if (!Node.isObjectLiteralExpression(route)) return;
  for (const prop of route.getProperties()) {
    if (!Node.isPropertyAssignment(prop)) continue;
    const init = prop.getInitializer();
    switch (prop.getName()) {
      case 'resolver':
        edges.push(...identifierEdges(sf, ctx, collectIdentifiers(init), 'di-inject'));
        break;
      case 'children':
        if (init && Node.isArrayLiteralExpression(init)) {
          for (const child of init.getElements()) {
            if (Node.isObjectLiteralExpression(child)) visitRoute(child, sf, ctx, edges);
            else edges.push(...identifierEdges(sf, ctx, collectIdentifiers(child), 'route-child'));
          }
        }
        break;
      case 'middlewares':
        edges.push(...identifierEdges(sf, ctx, collectIdentifiers(init), 'call'));
        break;
      default:
        break;
    }
  }
}
