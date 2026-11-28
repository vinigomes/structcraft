Regras de camadas com violações conhecidas (structcraft.yml):
- `order/dao.ts` importa `order/controller.ts` → camada "dados" depende de "controle"
- `billing/service.ts` importa `order/service.ts` → módulos não podem se importar (unlessSameModule)
- `shared/money.ts` importa `modules/order/service.ts` → shared não pode depender de módulos
- `order/types.ts` ↔ `order/service.ts` só por `import type` → não conta como ciclo
