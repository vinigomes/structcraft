import { Node, SyntaxKind, type SourceFile } from 'ts-morph';

import {
  decoratorConfigEdges,
  frameworkDecoratorName,
  identifierEdges,
  type DecoratorMap,
} from './decorators.js';
import type { ExtractContext, FrameworkExtractor, RawEdge } from './types.js';

const isAngularCore = (specifier: string): boolean => specifier === '@angular/core';

const DECORATORS: DecoratorMap = {
  NgModule: {
    imports: 'module-import',
    exports: 'module-import',
    declarations: 'module-import',
    bootstrap: 'module-import',
    providers: 'di-provide',
  },
  Component: { imports: 'module-import', providers: 'di-provide', viewProviders: 'di-provide' },
  Directive: { providers: 'di-provide' },
};

const INJECTABLE_CLASS_DECORATORS = new Set(['Component', 'Injectable', 'Directive', 'Pipe']);

export const angularExtractor: FrameworkExtractor = {
  id: 'angular',
  detect: (sf, ctx) =>
    [...ctx.symbols.bindings(sf).values()].some((b) => b.specifier.startsWith('@angular/')) ||
    sf.getText().includes('loadChildren') ||
    sf.getText().includes('loadComponent'),
  extract(sf, ctx) {
    return [
      ...decoratorConfigEdges(sf, ctx, DECORATORS, isAngularCore),
      ...constructorInjection(sf, ctx),
      ...injectCalls(sf, ctx),
      ...routeEdges(sf, ctx),
    ];
  },
};

/** constructor(private svc: OrdersService) em classes decoradas. */
function constructorInjection(sf: SourceFile, ctx: ExtractContext): RawEdge[] {
  const edges: RawEdge[] = [];
  for (const cls of sf.getClasses()) {
    const decorated = cls.getDecorators().some((d) => {
      const name = frameworkDecoratorName(sf, ctx, d.getName(), isAngularCore);
      return name !== undefined && INJECTABLE_CLASS_DECORATORS.has(name);
    });
    if (!decorated) continue;
    for (const ctor of cls.getConstructors()) {
      for (const param of ctor.getParameters()) {
        const typeNode = param.getTypeNode();
        if (!typeNode || !Node.isTypeReference(typeNode)) continue;
        const typeName = typeNode.getTypeName();
        if (!Node.isIdentifier(typeName)) continue;
        edges.push(...identifierEdges(sf, ctx, [typeName], 'di-inject'));
      }
    }
  }
  return edges;
}

/** inject(OrdersService) */
function injectCalls(sf: SourceFile, ctx: ExtractContext): RawEdge[] {
  const edges: RawEdge[] = [];
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isIdentifier(callee)) continue;
    if (frameworkDecoratorName(sf, ctx, callee.getText(), isAngularCore) !== 'inject') continue;
    const arg = call.getArguments()[0];
    if (arg && Node.isIdentifier(arg)) edges.push(...identifierEdges(sf, ctx, [arg], 'di-inject'));
  }
  return edges;
}

/** Rotas: loadChildren/loadComponent com import() e `component: X` em objetos de rota. */
function routeEdges(sf: SourceFile, ctx: ExtractContext): RawEdge[] {
  const edges: RawEdge[] = [];
  for (const prop of sf.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
    const name = prop.getName();
    const init = prop.getInitializer();
    if (!init) continue;
    if (name === 'loadChildren' || name === 'loadComponent') {
      const calls = [init, ...init.getDescendantsOfKind(SyntaxKind.CallExpression)];
      for (const call of calls) {
        if (!Node.isCallExpression(call) || call.getExpression().getKind() !== SyntaxKind.ImportKeyword)
          continue;
        const arg = call.getArguments()[0];
        if (!arg || !Node.isStringLiteral(arg)) continue;
        ctx.claimNode(call);
        const target = ctx.resolve(sf.getFilePath(), arg.getLiteralValue());
        if (target.kind !== 'unresolved') {
          edges.push({
            fromFile: sf.getFilePath(),
            target,
            kind: 'route-child',
            line: call.getStartLineNumber(),
          });
        }
      }
    } else if (name === 'component' && Node.isIdentifier(init)) {
      const owner = prop.getParent();
      if (Node.isObjectLiteralExpression(owner) && owner.getProperty('path')) {
        edges.push(...identifierEdges(sf, ctx, [init], 'route-child'));
      }
    }
  }
  return edges;
}
