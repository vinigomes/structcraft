Réplica sintética do padrão de DI por decorators (`@Bootstrap`, `@Component`, `Router.module`).
Não contém código real. O pacote `@acme/modular` é um stub local em `src/shared/modular.ts`.

Esperado (M1):
- `OrderController` → 2 arestas `di-inject` (OrderService, OrderPricingHandler)
- `MainModule` → `di-provide` para ServerProvider e DatabaseProvider (construtor sem tipos)
- `MainModule` → `module-import` para RouteModule
- `RouteModule` → `route-child` para OrderRouter
