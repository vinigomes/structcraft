# StructCraft — Especificação (v0.1)

> Nome provisório. Ferramenta desktop/CLI de análise de estrutura e arquitetura de código, inspirada na experiência de uso do Structure101 (2010–2015), reimplementada em clean-room e focada inicialmente em bases TypeScript (Node/Express e Angular).

---

## 1. Objetivo

Dar ao time uma forma visual e verificável de responder:

1. **Como o código está organizado de verdade?** (não como achamos que está)
2. **Onde estão os ciclos (tangles)** entre pastas, módulos e repositórios?
3. **Quais dependências violam a arquitetura pretendida?** (ex.: `handlers` importando `dao` direto)
4. **O que acontece se eu mover/extrair isto?** (simulação antes de refatorar)
5. **A estrutura está piorando?** (gate no CI que barra regressões)

### Não-objetivos (v1)

- Não é linter de estilo, nem análise de bugs/segurança (isso é Sonar/ESLint).
- Não executa o código; análise 100% estática.
- Não suporta Java/Python/C# na v1 (arquitetura deve permitir, mas não entregar).
- Não reproduz nomes, marca, ícones, layout de telas ou fórmulas proprietárias do Structure101.

---

## 2. Regras clean-room

- Fontes permitidas: memória de uso do produto, conceitos publicados na literatura (DSM — Steward, 1981; levelização — Lakos, _Large-Scale C++ Software Design_, 1996; componentes fortemente conexos — Tarjan, 1972), documentação/artigos públicos.
- Proibido: descompilar, inspecionar binários ou copiar assets do Structure101.
- Métricas próprias: a métrica de "excesso de complexidade" (seção 6.4) é definida aqui, não copiada.
- Terminologia própria na UI: **Mapa Nivelado** (não "LSM"), **Matriz** (DSM é termo genérico, pode usar), **Emaranhado** ou **Ciclo** (tangle), **Diagrama de Camadas**.

---

## 3. Stack-alvo da primeira versão (o que vamos analisar)

Padrões comuns em bases TypeScript de backend e frontend que a v1 precisa entender:

| Aspecto                    | Padrão típico                                                                                                                            | Implicação para o analisador                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend                    | Node, TypeScript, Express, `commonjs`                                                                                                    | Parsear TS/JS, `import` **e** `require()`                                                                                                                         |
| Aliases                    | `tsconfig.paths` (`@services`, `@utils/*`, `@shared/*`…) **e** `module-alias` no `package.json` (`_moduleAliases`)                       | Resolver ambos; divergência entre eles é um achado a reportar                                                                                                     |
| DI por decorators          | Pacotes `*/modular`: `@Bootstrap({ provides, imports })`, `@Component({ injects: [...] })`, `Router.module([...{ resolver, children }])` | Dependências declaradas nos decorators contam como arestas, mesmo sem tipo no construtor (ex.: `constructor(private app, private database)` injetado por posição) |
| Código compartilhado       | `src/shared` como **git submodule**                                                                                                      | Submodule vira um nó próprio, com fronteira explícita                                                                                                             |
| Pacotes internos           | Pacotes com escopo da organização (`@empresa/ui`, `@empresa/core`…)                                                                      | Tratados como dependências de primeira classe (não "node_modules genérico")                                                                                       |
| Frontend                   | Angular, Angular Material, RxJS                                                                                                          | NgModule `imports/declarations/providers`, injeção por construtor tipado, `loadChildren` lazy                                                                     |
| Organização                | Sistema espalhado em vários repositórios                                                                                                 | Suporte a **workspace multi-repo** (seção 5.3)                                                                                                                    |
| Estrutura típica de módulo | `modules/<nome>/{router,controller,service,dao,schema}.ts` + `handlers/`                                                                 | Base para as regras de camadas padrão (seção 6.5)                                                                                                                 |

---

## 4. Arquitetura da ferramenta

### 4.1 Linguagem e componentes

- **Núcleo em TypeScript (Node 22+)** usando a TypeScript Compiler API (via `ts-morph`) — é a única forma confiável de resolver `paths`, re-exports (`index.ts` barris), tipos de parâmetros de construtor e decorators.
- **Registro único de comandos** (`core/commands`): cada operação é um comando nomeado, com entrada/saída em JSON Schema (zod). O mesmo registro alimenta:
  - CLI (`structcraft <comando> [--json]`)
  - Servidor MCP (stdio) — para agentes rodarem e verificarem análises
  - UI desktop (via IPC)
- **UI desktop**: Tauri 2 + frontend web (Svelte ou React — decidir no M3) com renderização em Canvas/WebGL para a Matriz (precisa aguentar 5.000×5.000 células com scroll fluido).
- **Persistência**: modelo serializado em `.structcraft/model.json` (+ cache por hash de arquivo) e arquivo de projeto `structcraft.yml` versionável no repo.

### 4.2 Pipeline

```
descoberta de arquivos → parse (ts-morph) → extração de dependências → resolução
→ modelo hierárquico (grafo) → agregação por nível → métricas → visões / regras / relatórios
```

### 4.3 Modelo de dados (núcleo)

```ts
type NodeKind = 'workspace' | 'repo' | 'submodule' | 'package' | 'folder' | 'file' | 'symbol';

interface Node {
  id: string; // estável: "api:src/modules/pedidos/service.ts#PedidoService"
  kind: NodeKind;
  name: string;
  parent?: string;
  external?: boolean; // node_modules de terceiros
  origin?: 'local' | 'submodule' | 'internal-package' | 'third-party';
  loc?: number;
}

type EdgeKind =
  | 'import'
  | 'require'
  | 'dynamic-import'
  | 're-export'
  | 'type-only' // import type / uso só em tipo
  | 'di-inject' // @Component({ injects }) / construtor Angular
  | 'di-provide' // @Bootstrap({ provides })
  | 'module-import' // @Bootstrap({ imports }), NgModule imports
  | 'route-child' // Router.module children / loadChildren
  | 'extends'
  | 'implements'
  | 'call'
  | 'instantiate';

interface Edge {
  from: string;
  to: string; // sempre entre nós folha (file ou symbol)
  kind: EdgeKind;
  weight: number; // nº de ocorrências
  locations: { file: string; line: number }[];
}
```

Arestas entre nós de nível superior (pastas, repos) são **sempre derivadas** por agregação — nunca armazenadas.

---

## 5. Entrada / extração

### 5.1 Parsers (v1)

- `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs` (Angular templates `.html` ficam para v2).
- Respeitar `tsconfig.json` (incluindo `extends`, `include/exclude`, `baseUrl`, `paths`).
- Ler `_moduleAliases` do `package.json` e comparar com `paths` — emitir achado `alias-mismatch` quando divergirem.

### 5.2 Extratores de framework (plugins)

Interface:

```ts
interface FrameworkExtractor {
  id: string;
  detect(project: ProjectInfo): boolean;
  extract(sourceFile: SourceFile, ctx: ExtractContext): Edge[];
}
```

v1 entrega:

- `modular` — `@Bootstrap`, `@Component`, `Router.module`, `resolver`, `children`, `middlewares`.
- `angular` — `@NgModule`, `@Component`, `@Injectable`, injeção por construtor tipado, `inject()`, rotas `loadChildren`/`loadComponent`.
- `express` — opcional v1: `app.use`/`router.use` encadeando roteadores.

### 5.3 Workspace multi-repo

`structcraft.yml` pode declarar vários repos locais:

```yaml
workspace: minha-empresa
repos:
  - path: ../api
  - path: ../admin
  - path: ../billing-api
internalPackages: ['@minha-empresa/*']
submodules: resolve # resolve | boundary | ignore
```

- Submodules: `resolve` analisa o conteúdo; `boundary` só registra o nó; `ignore` descarta.
- Pacotes internos (ex.: `@minha-empresa/*`) instalados em `node_modules` são ligados ao repo de origem quando ele estiver no workspace.

### 5.4 Segurança na ingestão

- **Nunca** exibir, logar ou serializar credenciais embutidas em URLs (ex.: `https://user:token@gitlab.com/...` em `.gitmodules`). Toda URL passa por redaction (`https://***@gitlab.com/...`).
- Bônus v1: emitir achado `credential-in-config` quando detectar token em `.gitmodules`, `.npmrc` ou `package.json`.

---

## 6. Análises

### 6.1 Agregação hierárquica

Para qualquer nível de expansão (repo → pasta → arquivo → símbolo), calcular arestas agregadas com peso somado e lista de arestas folha que as compõem (para drill-down).

### 6.2 Ciclos (emaranhados)

- SCC de Tarjan em **cada nível de agregação**, não só no nível de arquivo.
- Para cada ciclo: membros, arestas "mais baratas para cortar" (menor peso que quebra o ciclo — heurística de feedback arc set) e as linhas de código envolvidas.
- Por padrão, arestas `type-only` são mostradas mas **não** contam para ciclos (configurável).

### 6.3 Levelização

- Condensar SCCs; atribuir nível = maior caminho até um nó sem dependências.
- Dentro de cada pasta, ordenar filhos por nível (base embaixo, consumidores em cima).

### 6.4 Métrica de excesso de complexidade (definição própria)

Para cada nó composto (pasta/repo):

- `fanOut` e `fanIn` dos filhos dentro do mesmo pai;
- `tangleRatio` = arestas internas em ciclo ÷ arestas internas;
- `width` = nº de filhos diretos;
- **Excesso** = `max(0, width − W)` + `α · tangleRatio · arestasInternas` + `max(0, fanOutMédio − F)`, com `W = 25`, `F = 10`, `α = 1` configuráveis.
  Objetivo: ranking "onde dói mais". A fórmula é deliberadamente simples e deve ser calibrada com dados reais no M2.

### 6.5 Regras de arquitetura

`structcraft.yml`:

```yaml
layers: # cima pode depender de baixo, nunca o contrário
  - name: entrada
    match: ['**/router.ts', '**/proxy.ts']
  - name: controle
    match: ['**/controller.ts']
  - name: aplicação
    match: ['**/handlers/**', '**/service.ts']
  - name: dados
    match: ['**/dao.ts', '**/schema.ts']
  - name: shared
    match: ['src/shared/**']
rules:
  - forbid: { from: 'src/modules/*/**', to: 'src/modules/*/**', unlessSameModule: true }
  - forbid: { from: 'src/shared/**', to: 'src/modules/**' }
strict: false # true = proíbe também pular camadas
```

Saída: lista de violações com arquivo:linha e tipo de aresta. As regras padrão acima refletem a estrutura comum `router → controller → service/handlers → dao/schema`.

Extensões, todas opcionais e compatíveis com o formato acima:

- `layers[].mayDependOn: [nomes]` — lista explícita de camadas permitidas para a camada; substitui a regra de ordem para ela (`[]` isola a camada).
- `rules[].noCycles: glob | [globs]` — proíbe ciclos cujos membros estejam todos no escopo.
- `rules[].id` — chave estável da violação (`forbid:<id>`, `no-cycles:<id>`) no lugar do índice.
- `rules[].severity: error | warning` — `warning` aparece no `rules-check`, na UI e no MCP, mas não falha o `rules-check` (padrão `--fail-on error`) nem entra no baseline.
- Camadas e regras recusam chaves desconhecidas; nomes de camada e ids devem ser únicos; `mayDependOn` só aceita camadas declaradas.
- JSON Schema gerado do schema zod em `schema/structcraft.schema.json`.

Referência completa e contrato da saída JSON: `docs/regras-de-arquitetura.md`.

### 6.6 Simulação (what-if)

- Ações sobre um **modelo virtual**: mover nó, renomear, extrair símbolos para novo arquivo/pasta, mesclar pastas.
- Recalcular ciclos, violações e excesso a cada ação; mostrar diff antes/depois.
- Exportar a lista de ações como plano (Markdown + JSON) para executar manualmente ou por agente.

### 6.7 Baseline e CI

- `structcraft baseline save` grava o estado atual (ciclos, violações, métricas).
- `structcraft check` falha (exit ≠ 0) apenas com **regressões** em relação ao baseline: novo ciclo, nova violação, excesso acima do limite.
- Saída em JUnit XML e Code Quality JSON do GitLab para aparecer no MR.

### 6.8 Evolução ao longo dos commits

- `structcraft history` mede uma amostra de commits do git (linha principal, `--first-parent`): até `--max` commits espaçados por igual na faixa (`--range`, `--since`), sempre com o primeiro e o último.
- Métricas por commit: arquivos, dependências entre arquivos, ciclos, itens em ciclos, maior ciclo, violações e excesso (total e máximo), com os mesmos filtros de `cycles`, `rules-check` e `excess`.
- Por padrão aplica o `structcraft.yml` atual a todos os commits (comparação igual com igual); `--config commit` usa o de cada commit.
- O repositório do usuário não é alterado: cada commit é materializado numa pasta temporária com índice próprio (`GIT_INDEX_FILE` + `read-tree`). Commits com a mesma árvore na pasta analisada reaproveitam as métricas, e o cache fica em `.structcraft/history.json` (invalidado quando a configuração ou o cálculo mudam).
- A série vai para o payload da UI e aparece na visão **Evolução** (`ui`, `report` e `history --out`).

---

## 7. Visões (UI)

1. **Matriz (DSM)** — linhas/colunas hierárquicas expansíveis, ordem levelizada, células com peso, ciclos destacados, clique na célula → lista de arestas folha com link para arquivo:linha.
2. **Mapa Nivelado** — caixas aninhadas por hierarquia, filhos dispostos por nível, setas só para dependências "para cima" (as erradas) por padrão.
3. **Grafo de vizinhança** — nó selecionado + dependências/dependentes até N saltos.
4. **Diagrama de Camadas** — camadas da 6.5 com contagem de violações entre elas.
5. **Painel de achados** — ciclos, violações, excesso, alias-mismatch, credenciais; ordenável e exportável.
6. **Modo simulação** — mesma UI, com faixa indicando "modelo virtual" e painel de ações desfazíveis.
7. **Evolução** — um gráfico por métrica ao longo dos commits e tabela com o que melhorou ou piorou em cada um (seção 6.8).

Interações obrigatórias: busca por nome (Ctrl+K), expandir/colapsar por nível, filtro por tipo de aresta, abrir arquivo no VS Code (`code -g arquivo:linha`).

---

## 8. Comandos (registro único)

| Comando                   | Descrição                                         |
| ------------------------- | ------------------------------------------------- |
| `scan`                    | Analisa workspace/repo e grava modelo             |
| `tree`                    | Lista hierarquia com métricas                     |
| `deps <nó>`               | Dependências/dependentes de um nó (com `--level`) |
| `matrix <nó>`             | Matriz agregada dos filhos de um nó               |
| `cycles [nó]`             | Ciclos por nível                                  |
| `levels <nó>`             | Levelização dos filhos                            |
| `excess`                  | Ranking de excesso                                |
| `rules-check`             | Violações das regras (sai com 1 se houver erro)   |
| `simulate <ações.json>`   | Aplica ações virtuais e retorna diff              |
| `baseline save` / `check` | Gate de CI                                        |
| `report`                  | Relatório HTML autocontido                        |
| `history`                 | Métricas ao longo dos commits do git              |

Todos com `--json`. Todos expostos como tools no servidor MCP com o mesmo nome (`structcraft_scan`, …).

---

## 9. Requisitos não funcionais

- `scan` de um repo com centenas de arquivos < 10 s a frio, < 2 s incremental.
- Workspace de 15 repos / 5.000 arquivos < 90 s a frio.
- Matriz 5.000×5.000 navegável a 60 fps (virtualização + Canvas/WebGL).
- Funciona offline, sem telemetria, sem conta.
- Determinístico: mesmo código → mesmo `model.json` (ordenação estável de IDs).

---

## 10. Marcos

| Marco                                      | Entrega                                                                           | Critério de aceite                                                                                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M0** — Fundação                          | Repo, registro de comandos, CLI, MCP, fixtures de teste                           | `structcraft --help` e MCP listam comandos; CI verde                                                                                                                                               |
| **M1** — Extração TS                       | Parser + resolução `paths`/`module-alias`/barris + submodule + extrator `modular` | No fixture `modular-di`: `@Component({ injects })` gera arestas `di-inject`; `@shared/*` resolve via `paths`; no fixture `aliases`, `alias-mismatch` detecta alias presente só em `_moduleAliases` |
| **M2** — Análises                          | Agregação, ciclos, levelização, excesso, regras                                   | Fixtures com ciclos conhecidos detectados 100%; violações das regras padrão listadas com arquivo:linha                                                                                             |
| **M3** — UI v1                             | Tauri com Matriz + painel de achados + drill-down                                 | Abre workspace, navega Matriz, clica célula e abre arquivo no VS Code                                                                                                                              |
| **M4** — Mapa Nivelado + Camadas + Angular | Visões 2 e 4, extrator `angular`                                                  | Fixture `angular-basic` analisado com NgModules, injeções e rotas lazy                                                                                                                             |
| **M5** — Simulação + CI                    | What-if, baseline, `check`, saída GitLab                                          | MR com nova violação falha no pipeline; MR sem regressão passa                                                                                                                                     |

---

## 11. Fixtures de teste

- `fixtures/minimal-cycle` — 3 arquivos em ciclo.
- `fixtures/aliases` — `paths` e `_moduleAliases` divergentes.
- `fixtures/modular-di` — réplica sintética (sem código real) do padrão `@Bootstrap`/`@Component`/`Router.module`.
- `fixtures/submodule` — submodule com URL contendo credencial falsa (teste de redaction).
- `fixtures/angular-basic` — NgModule com lazy route.
- `fixtures/rules-graph` — camadas com `mayDependOn`, regra `noCycles` com escopo e regra com `severity: warning`.
- Golden files: `model.json` e saída `--json` de cada comando versionados; qualquer diferença quebra o teste.

> Código real de terceiros **não** entra no repositório da ferramenta; testes com repos reais rodam só localmente.

---

## 12. Questões em aberto

1. ~~Svelte ou React no front do Tauri?~~ **Decidido:** React + Vite, com a Matriz em Canvas virtualizado (3.900 linhas a ~60 fps no teste com 3.600 arquivos). A mesma interface serve o `ui`, o relatório e o app Tauri.
2. ~~`type-only` conta para ciclo por padrão?~~ **Decidido:** não (`analysis.typeOnlyInCycles: false`); a matriz mostra essas arestas, com filtro.
3. ~~Granularidade padrão da UI: arquivo ou símbolo?~~ **Decidido:** arquivo. Na simulação, "extrair" move arquivos para uma pasta nova; extração de símbolos fica para quando houver granularidade de símbolo.
4. ~~Ferramenta interna ou projeto open source?~~ **Decidido (28/11/2026):** projeto open source, licença dupla MIT OR Apache-2.0, em `github.com/vinigomes/structcraft`.
