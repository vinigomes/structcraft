import type { Node, SourceFile } from 'ts-morph';

import type { Resolution } from '../extract/resolver.js';
import type { SymbolIndex } from '../extract/symbols.js';
import type { EdgeKind } from '../model/types.js';

/** Aresta crua, antes de virar ID de nó: origem e destino ainda em caminho absoluto/pacote. */
export interface RawEdge {
  fromFile: string;
  target: Resolution;
  kind: EdgeKind;
  line: number;
}

export interface ExtractContext {
  symbols: SymbolIndex;
  resolve(fromFile: string, specifier: string): Resolution;
  /** Marca chamadas de import() já tratadas por um extrator, para não virarem dynamic-import. */
  claimNode(node: Node): void;
}

export interface FrameworkExtractor {
  id: string;
  /** Decide por arquivo se o extrator se aplica (barato: olha só os imports). */
  detect(sf: SourceFile, ctx: ExtractContext): boolean;
  extract(sf: SourceFile, ctx: ExtractContext): RawEdge[];
}
