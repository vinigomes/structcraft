// Stub mínimo para o fixture compilar; imita a forma da API, não a implementação.
type Ctor = new (...args: never[]) => unknown;
export const Bootstrap = (_meta: { provides: Ctor[]; imports: unknown[] }) => (_target: Ctor): void => undefined;
export const Component = (_meta: { injects: Ctor[] }) => (_target: Ctor): void => undefined;
export const Router = {
  module: (routes: { resolver: Ctor; children: unknown[]; metadata?: { name: string } }[]) => routes,
};
