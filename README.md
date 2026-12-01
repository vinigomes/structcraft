# StructCraft

Ferramenta de análise de estrutura e arquitetura de código. Lê o projeto TypeScript/JavaScript, monta o grafo de dependências hierárquico (repo → pastas → arquivos) e mostra onde a estrutura dói: ciclos em qualquer nível, dependências que violam as camadas e pastas complexas demais. Dá para simular uma refatoração antes de mexer no código e barrar regressões no CI.

Começa pelo ecossistema TypeScript (Node/Express e Angular), com suporte específico a injeção de dependência declarada em decorators (`@Bootstrap`, `@Component({ injects })`, `Router.module`), aliases do `tsconfig` e do `module-alias`, barris (`index.ts`), git submodules e workspaces com vários repositórios.

> **Status:** alpha. Funciona de ponta a ponta (CLI, MCP, interface, relatório, gate de CI e app desktop), mas a API e o formato do `structcraft.yml` ainda podem mudar.

## Três jeitos de usar

| Jeito           | Para quem                                          | Como                                                                         |
| --------------- | -------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Online**      | repositórios públicos do GitHub, sem instalar nada | cole `dono/repo` no site; ou conecte sua IA ao MCP online                    |
| **Local (npm)** | repositórios privados, código da empresa, CI       | `npx structcraft ui .`                                                       |
| **App desktop** | quem prefere janela própria                        | instalador nas [Releases](https://github.com/vinigomes/structcraft/releases) |

O modo online só lê repositórios **públicos**, clonados sem histórico e descartados depois (fica um cache curto em memória). Para código privado, rode localmente: nada sai da sua máquina.

## Instalação

Requer Node 22 ou mais novo.

```bash
npx structcraft ui .        # sem instalar
npm i -g structcraft        # ou instala o comando `structcraft`
```

A partir do código-fonte:

```bash
git clone https://github.com/vinigomes/structcraft && cd structcraft
npm install
npm run build
npm link            # deixa o comando `structcraft` disponível
```

## Primeiros passos

```bash
structcraft ui ../meu-repo          # abre a interface no navegador
structcraft scan ../meu-repo        # resumo + grava .structcraft/model.json
structcraft cycles ../meu-repo      # ciclos e onde cortar
structcraft rules-check ../meu-repo # violações de camadas
structcraft report ../meu-repo      # HTML interativo, autocontido, funciona offline
```

Todo comando aceita `--json` (saída determinística) e `--help`.

## Interface

`structcraft ui <pasta>` sobe um servidor local (só em `127.0.0.1`) e abre a interface:

- **Matriz** de dependências hierárquica: expanda pastas na própria matriz; a ordem é levelizada (consumidores em cima, base embaixo). Células vermelhas abaixo da diagonal são dependências "para cima", ou seja, ciclos. Clique numa célula para ver os arquivos e linhas que a compõem.
- **Mapa nivelado**: os filhos de uma pasta dispostos por nível, com as setas que quebram a levelização em destaque.
- **Vizinhança**: quem usa o item selecionado e do que ele depende.
- **Camadas**: as camadas do `structcraft.yml`, com as dependências permitidas e as violações.
- **Achados**: ciclos (com o corte sugerido), violações, excesso de complexidade e problemas da extração.
- **Simulação**: mova, renomeie, mescle, extraia ou corte dependências num modelo virtual e veja ciclos, violações e excesso antes e depois. Exporte o plano em Markdown e JSON.

No modo `ui`, clique em `arquivo:linha` para abrir no VS Code (`code -g`; troque com `STRUCTCRAFT_EDITOR`). Busca rápida com `Ctrl+K`.

`structcraft report` gera a mesma interface num único arquivo HTML, com o modelo embutido, para anexar num MR ou mandar para alguém.

## Comandos

| Comando                     | O que faz                                                            |
| --------------------------- | -------------------------------------------------------------------- |
| `scan`                      | Analisa e grava `.structcraft/model.json`                            |
| `tree`                      | Hierarquia com contagem de arquivos e linhas                         |
| `deps --node <id>`          | Dependências e dependentes de um item (`--level file\|folder\|repo`) |
| `matrix [--node <id>]`      | Matriz de dependências em texto                                      |
| `cycles`                    | Ciclos em todos os níveis, com corte sugerido                        |
| `levels [--node <id>]`      | Levelização dos filhos de um item                                    |
| `excess`                    | Ranking de excesso de complexidade                                   |
| `rules-check`               | Violações das regras de arquitetura                                  |
| `simulate --actions <json>` | Antes/depois de ações virtuais e plano em Markdown                   |
| `baseline-save`             | Grava o estado atual como baseline                                   |
| `check`                     | Gate de CI: falha só com regressões em relação ao baseline           |
| `compare --base <pasta>`    | Compara com outra versão (base do PR) e lista o que piorou           |
| `report`                    | Relatório HTML autocontido                                           |
| `ui`                        | Interface num servidor local                                         |
| `commands`                  | Lista os comandos e seus schemas                                     |

IDs de item seguem o formato `<repo>:<caminho>`, por exemplo `api:src/modules/pedidos`. Os comandos que analisam aceitam `--model .structcraft/model.json` para reaproveitar uma varredura.

## Configuração (`structcraft.yml`)

Opcional. Sem ele, a ferramenta analisa a pasta como um repo único e usa camadas padrão (`router → controller → service/handlers → dao/schema`).

```yaml
workspace: minha-empresa
repos: # vários repos locais no mesmo modelo
  - path: ../api
  - path: ../admin
internalPackages: ['@minha-empresa/*']
submodules: resolve # resolve | boundary | ignore
exclude: ['**/*.spec.ts']

layers: # de cima para baixo: cima pode depender de baixo
  - name: entrada
    match: ['**/router.ts']
  - name: controle
    match: ['**/controller.ts']
  - name: aplicação
    match: ['**/handlers/**', '**/service.ts']
  - name: dados
    match: ['**/dao.ts', '**/schema.ts']
rules:
  - forbid: { from: 'src/modules/*/**', to: 'src/modules/*/**', unlessSameModule: true }
    reason: módulos se comunicam só por contratos em shared
  - forbid: { from: 'src/shared/**', to: 'src/modules/**' }
strict: false # true: proíbe também pular camadas

analysis:
  typeOnlyInCycles: false # import type não conta para ciclos (padrão)
  followBarrels: true # imports nomeados apontam para quem declara, atravessando index.ts
excess:
  width: 25
  fanOut: 10
  alpha: 1
  threshold: 0 # acima disso, o check considera achado
```

## Gate de CI

Grave o baseline uma vez e faça commit dele. O `check` só falha quando surge um ciclo novo, uma violação nova ou quando o excesso de uma pasta piora.

```bash
structcraft baseline-save
git add .structcraft/baseline.json
```

GitLab (aparece no widget de qualidade do MR):

```yaml
structcraft:
  image: node:22
  script:
    - npx structcraft check --format gitlab --out gl-code-quality.json
  artifacts:
    reports:
      codequality: gl-code-quality.json
```

GitHub Actions (anotações no PR):

```yaml
- run: npx structcraft check --format github
```

Também há `--format junit` para qualquer CI que leia JUnit.

## GitHub Action (comentário no PR)

A Action compara a estrutura da branch de destino com a do PR, sem precisar de baseline, e comenta no PR o que piorou: ciclos novos ou que cresceram, violações de regra novas, pastas com excesso maior, dependências novas entre pastas e pacotes externos novos. O comentário é atualizado a cada push, em vez de duplicar, e as linhas que criaram ciclos ou violações aparecem anotadas no diff.

```yaml
name: Estrutura
on: pull_request

permissions:
  contents: read
  pull-requests: write # para comentar

jobs:
  structcraft:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: vinigomes/structcraft@v0
        with:
          fail-on: cycles # none | cycles | violations | regressions
```

| Entrada               | Padrão             | O que faz                                                                                              |
| --------------------- | ------------------ | ------------------------------------------------------------------------------------------------------ |
| `path`                | `.`                | Pasta do repo ou workspace (com `structcraft.yml`)                                                     |
| `fail-on`             | `none`             | Falha o check com `cycles` (ciclo novo ou maior), `violations` (+ regras) ou `regressions` (+ excesso) |
| `comment`             | `true`             | Comenta no PR (com `false`, o relatório fica só no resumo do job)                                      |
| `base-ref`            | base do PR         | Commit, branch ou tag para comparar; no `push`, o commit anterior                                      |
| `max-items`           | `20`               | Itens por lista no comentário                                                                          |
| `structcraft-version` | a versão da Action | Versão do pacote no npm; `source` compila a partir do código da Action                                 |
| `node-version`        | `22`               | Node instalado para rodar (vazio usa o do runner)                                                      |

Saídas: `passed`, `new-cycles`, `new-violations`, `worse-excess`, `new-dependencies` e `report` (caminho do Markdown). As duas versões são julgadas com o `structcraft.yml` do PR, então mudar as regras no próprio PR não gera falsos alarmes. Em PRs vindos de fork o token não pode comentar: a Action avisa e deixa o relatório no resumo do job.

A mesma comparação roda fora do GitHub:

```bash
git worktree add ../base origin/main
structcraft compare . --base ../base --format markdown --fail-on cycles
```

## Servidor MCP

Cada comando vira uma tool `structcraft_<comando>`, para o Claude (ou outro agente) analisar a estrutura, investigar e simular refatorações.

O jeito mais fácil de configurar é deixar o StructCraft gerar o trecho com os caminhos certos da sua máquina:

- **App desktop:** botão **Usar no Claude**, no topo da interface, com opção de copiar.
- **Terminal:** `structcraft mcp-config <pasta-do-workspace>`.

O resultado é algo assim (Claude Desktop → Configurações → Desenvolvedor → Editar configuração, dentro de `mcpServers`):

```json
{
  "mcpServers": {
    "structcraft": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["<caminho do structcraft>\\main.mjs", "mcp", "C:\\caminho\\do\\workspace"]
    }
  }
}
```

Para o Claude Code, o mesmo comando mostra a linha `claude mcp add ...` pronta. O servidor também roda direto com `structcraft mcp <pasta>`.

### MCP online (repositórios públicos)

O serviço online expõe o MCP por HTTP em `https://<seu-servico>/mcp` (Streamable HTTP, sem sessão e sem login). Cada tool recebe `repo` (`dono/repo` ou URL do GitHub) em vez de uma pasta, e `structcraft_open_ui` devolve o link da interface do repositório.

- **Claude (web/desktop):** Configurações → Conectores → Adicionar conector personalizado → cole a URL `/mcp`.
- **Claude Code:** `claude mcp add --transport http structcraft https://<seu-servico>/mcp`.

Para repositórios privados use o MCP local (acima): o online não tem acesso a eles, de propósito.

## Serviço online (hospedar)

`structcraft serve` sobe o site, a análise de repositórios públicos (`/r/<dono>/<repo>`) e o MCP (`/mcp`). O `Dockerfile` roda em qualquer host de containers; o `render.yaml` publica no plano gratuito do Render (New → Blueprint → este repositório).

```bash
structcraft serve --port 8080           # local
docker build -t structcraft . && docker run -p 10000:10000 structcraft
```

Variáveis: `PORT`, `STRUCTCRAFT_PUBLIC_URL`, `STRUCTCRAFT_MAX_FILES` (2500 na imagem), `STRUCTCRAFT_MAX_MB` (80), `STRUCTCRAFT_CLONE_TIMEOUT_MS`, `STRUCTCRAFT_CACHE_SIZE`, `STRUCTCRAFT_CACHE_TTL_MS`. Há limite de 20 análises novas por IP por hora. O clone é raso, sem links simbólicos, hooks nem protocolos locais.

A landing estática e uma demonstração vão para o GitHub Pages pelo workflow `Site` (`npm run build:site` gera em `site/`).

## App desktop

`app/src-tauri` empacota a mesma interface numa janela nativa (Tauri 2). O app pede a pasta, sobe o `structcraft ui` como processo filho e precisa do Node 22+ instalado.

```bash
npm run build
cd app/src-tauri && cargo tauri build   # ou: cargo build --release
```

## Desenvolvimento

```bash
npm run verify                   # lint + typecheck + testes
npm run dev -- cycles fixtures/layers
npm run dev:app                  # interface com hot reload (precisa de structcraft ui rodando para /api)
UPDATE_GOLDEN=1 npm test         # regenera golden files (revise o diff!)
```

Arquitetura, regras do projeto e fluxo de trabalho para agentes: [`AGENTS.md`](AGENTS.md). Especificação: [`SPEC.md`](SPEC.md).

## Clean-room

StructCraft é uma reimplementação independente, baseada em conceitos publicados (matriz de dependências, levelização de Lakos, componentes fortemente conexos de Tarjan, heurística de feedback arc set de Eades, Lin e Smyth). Não contém código, assets ou marcas de nenhum produto comercial e não tem afiliação com eles.

## Licença

Licenciado sob sua escolha de:

- MIT ([LICENSE-MIT](LICENSE-MIT))
- Apache License 2.0 ([LICENSE-APACHE](LICENSE-APACHE))

Salvo declaração explícita em contrário, qualquer contribuição enviada para inclusão neste projeto, conforme definido na licença Apache-2.0, será licenciada nos termos acima, sem termos ou condições adicionais.
