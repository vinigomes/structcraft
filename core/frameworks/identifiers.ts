import { Node } from 'ts-morph';

/** Coleta identificadores relevantes de uma expressão de configuração (arrays, objetos, chamadas). */
export function collectIdentifiers(node: Node | undefined, out: Node[] = []): Node[] {
  if (!node) return out;
  if (Node.isIdentifier(node)) {
    out.push(node);
  } else if (Node.isArrayLiteralExpression(node)) {
    for (const el of node.getElements()) collectIdentifiers(el, out);
  } else if (Node.isSpreadElement(node)) {
    collectIdentifiers(node.getExpression(), out);
  } else if (Node.isObjectLiteralExpression(node)) {
    for (const prop of node.getProperties()) {
      if (Node.isPropertyAssignment(prop)) collectIdentifiers(prop.getInitializer(), out);
      else if (Node.isShorthandPropertyAssignment(prop)) out.push(prop.getNameNode());
    }
  } else if (Node.isCallExpression(node)) {
    const callee = node.getExpression();
    // forwardRef(() => X) e afins: olha dentro dos argumentos; Foo() conta o próprio Foo.
    if (Node.isIdentifier(callee)) out.push(callee);
    else if (Node.isPropertyAccessExpression(callee)) out.push(rootIdentifier(callee));
    for (const arg of node.getArguments()) collectIdentifiers(arg, out);
  } else if (Node.isArrowFunction(node)) {
    const body = node.getBody();
    if (!Node.isBlock(body)) collectIdentifiers(body, out);
  } else if (Node.isPropertyAccessExpression(node)) {
    out.push(rootIdentifier(node));
  } else if (Node.isAsExpression(node) || Node.isParenthesizedExpression(node)) {
    collectIdentifiers(node.getExpression(), out);
  }
  return out;
}

function rootIdentifier(node: Node): Node {
  let current: Node = node;
  while (Node.isPropertyAccessExpression(current)) current = current.getExpression();
  return current;
}
