# Regras de arquitetura como código

As regras de arquitetura ficam no `structcraft.yml`, versionado junto com o código. O mesmo arquivo é checado:

- no terminal e no CI, por `structcraft rules-check` (falha com código 1 quando há erro);
- pelo gate de baseline, `structcraft check`, que só barra violações **novas**;
- por agentes de IA, pela tool MCP `structcraft_rules_check`;
- na interface (`structcraft ui` e `report`), no Diagrama de Camadas e no painel de achados.

Sem `structcraft.yml`, valem as camadas padrão `router → controller → service/handlers → dao/schema` e a regra "shared não depende de módulos".

## Formato

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/vinigomes/structcraft/main/schema/structcraft.schema.json

layers: # de cima para baixo
  - name: ui
    match: ['src/ui/**']
    mayDependOn: [application, domain] # lista explícita (opcional)
  - name: infra
    match: ['src/infra/**']
    mayDependOn: [application, domain]
  - name: application
    match: ['src/application/**']
    mayDependOn: [domain]
  - name: domain
    match: ['src/domain/**']
    mayDependOn: [] # não depende de nenhuma outra camada
strict: false # sem mayDependOn: true proíbe também pular camadas

rules:
  - id: dominio-sem-ciclos
    noCycles: 'src/domain/**'
    reason: o domínio precisa ser acíclico
  - id: ui-sem-legado
    forbid: { from: 'src/ui/**', to: 'src/legacy/**' }
    severity: warning
    reason: telas novas não devem usar o código legado
  - forbid: { from: 'src/modules/*/**', to: 'src/modules/*/**', unlessSameModule: true }
    reason: módulos se comunicam só por contratos em shared
```

Os globs são relativos à raiz de cada repo e aceitam `**`, `*`, `?` e `{a,b}`.

### Camadas (`layers`)

| Campo         | Obrigatório | O que faz                                                                   |
| ------------- | ----------- | --------------------------------------------------------------------------- |
| `name`        | sim         | Nome da camada, único.                                                      |
| `match`       | sim         | Globs dos arquivos da camada. Um arquivo fica na primeira camada que casar. |
| `mayDependOn` | não         | Camadas das quais esta pode depender. Substitui a regra de ordem para ela.  |

Como uma dependência entre camadas é julgada (só arestas dentro do mesmo repo, e entre arquivos que estão em alguma camada):

1. **Com `mayDependOn` na camada de origem**: só são permitidas as camadas listadas (e a própria camada). `mayDependOn: []` isola a camada. Isso permite arquiteturas que não são uma pilha, como a hexagonal: no exemplo acima, `ui` fica acima de `infra` mas não pode depender dela.
2. **Sem `mayDependOn`**: vale a ordem. Cima pode depender de baixo, nunca o contrário. Com `strict: true`, também não pode pular camadas.

Dá para misturar: camadas com `mayDependOn` usam a lista, as outras usam a ordem.

### Regras (`rules`)

Toda regra aceita:

| Campo      | O que faz                                                                         |
| ---------- | --------------------------------------------------------------------------------- |
| `id`       | Identificador estável (letras, números, `.`, `_`, `-`). Vira a chave da violação. |
| `reason`   | Texto mostrado na violação.                                                       |
| `severity` | `error` (padrão) ou `warning`. Aviso aparece em todo lugar, mas não falha o CI.   |

Prefira sempre dar um `id`. Sem ele, a regra é identificada pela posição na lista, e reordenar as regras muda as chaves gravadas no baseline.

**`forbid`**: proíbe dependências de arquivos que casam com `from` para arquivos que casam com `to`. Com `unlessSameModule: true`, a regra não vale quando o trecho que casa com o primeiro `*` dos dois padrões é o mesmo (o "módulo").

**`noCycles`**: proíbe ciclos dentro de um escopo (um glob ou uma lista). Um ciclo, em qualquer nível da hierarquia, entra na regra quando todos os membros estão no escopo. Use `'**'` para o repo inteiro. Cada ciclo vira uma violação por dependência do corte sugerido, com os membros em `cycle`. Arestas `import type` seguem `analysis.typeOnlyInCycles`.

### Validação

O arquivo é validado ao carregar. Camada repetida, `mayDependOn` apontando para camada que não existe, `id` repetido, severidade inválida e chave desconhecida em camadas ou regras (como `mayDependsOn`) dão erro com o caminho do problema:

```
Erro: structcraft.yml inválido: layers.0.mayDependOn.0: camada "b" não existe em layers
```

O JSON Schema em [`schema/structcraft.schema.json`](../schema/structcraft.schema.json) é gerado do mesmo schema usado pela ferramenta. Com a linha `# yaml-language-server: $schema=...` no topo, editores com a extensão YAML (VS Code, por exemplo) completam e validam o arquivo enquanto você digita.

## `rules-check`

```bash
structcraft rules-check .                   # texto, sai com 1 se houver erro
structcraft rules-check . --json            # contrato estável, abaixo
structcraft rules-check . --fail-on warning # avisos também falham
structcraft rules-check . --fail-on never   # só relata
```

### Saída JSON (contrato)

Mesmo formato no `--json` do CLI e no `structuredContent` da tool MCP `structcraft_rules_check`. Mudanças futuras serão só aditivas.

```json
{
  "passed": false,
  "usingDefaults": false,
  "layers": ["ui", "infra", "application", "domain"],
  "errors": 3,
  "warnings": 1,
  "violations": [
    {
      "rule": "layer:ui>infra",
      "severity": "error",
      "message": "Camada \"ui\" não pode depender de \"infra\" (permitidas: application, domain)",
      "from": "rules-graph:src/ui/order-page.ts",
      "to": "rules-graph:src/infra/order-repository.ts",
      "kinds": ["import"],
      "layerFrom": "ui",
      "layerTo": "infra",
      "locations": [{ "file": "rules-graph:src/ui/order-page.ts", "line": 2 }]
    }
  ]
}
```

| Campo                  | Significado                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `passed`               | `false` quando alguma violação atinge a severidade de `--fail-on` (padrão `error`). Define o código de saída. |
| `usingDefaults`        | `true` quando não há `layers` nem `rules` no `structcraft.yml`.                                               |
| `errors` / `warnings`  | Contagem por severidade.                                                                                      |
| `violations[].rule`    | `layer:<de>><para>`, `layer-skip:<de>><para>`, `forbid:<id ou índice>` ou `no-cycles:<id ou índice>`.         |
| `violations[].from/to` | IDs de nó (`<repo>:<caminho>`). Numa violação `no-cycles`, o par é o corte sugerido.                          |
| `kinds`                | Tipos de aresta envolvidos (`import`, `type-only`, `di-inject`…).                                             |
| `layerFrom/layerTo`    | Só em violações de camada.                                                                                    |
| `cycle`                | Só em `no-cycles`: os membros do ciclo.                                                                       |
| `locations`            | `file` (ID do arquivo) e `line` (1-based) de cada import ou injeção. É onde colocar o diagnóstico no editor.  |

Para transformar um ID em caminho no disco: tire o prefixo `<repo>:` e junte com a pasta do repo (num workspace de repo único, a própria pasta analisada).

## `rules-check` ou `check`?

- **`rules-check`** compara o código com as regras. Use quando o projeto já está dentro das regras, ou para ver tudo o que está fora.
- **`check`** compara com o baseline gravado por `baseline-save`. Use num projeto que já tem violações e quer só impedir que piore. Ele conta ciclos, violações de regra com severidade `error` e excesso de complexidade; avisos ficam de fora.

```yaml
# GitHub Actions: projeto que já segue as regras
- run: npx structcraft rules-check .
```
