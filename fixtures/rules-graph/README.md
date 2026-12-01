Regras de arquitetura com camadas explícitas (`mayDependOn`), ciclos proibidos (`noCycles`) e severidade (structcraft.yml):
- `domain/customer.ts` importa `application/place-order.ts` → "domain" não pode depender de nada (erro)
- `ui/order-page.ts` importa `infra/order-repository.ts` → "ui" só pode depender de application e domain (erro), mesmo estando acima de infra
- `domain/order.ts` ↔ `domain/money.ts` → ciclo proibido pela regra `dominio-sem-ciclos` (erro)
- `ui/order-page.ts` importa `legacy/format.ts` → regra `ui-sem-legado` com `severity: warning` (aviso)
- `legacy/format.ts` ↔ `legacy/pad.ts` → ciclo fora do escopo de `noCycles`: não é violação de regra
- `infra` → `application` e `application` → `domain` são permitidos
