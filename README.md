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
structcraft rules-check ../meu-repo # regras de arquitetura (sai com 1 se houver erro)
structcraft report ../meu-repo      # HTML interativo, autocontido, funciona offline
structcraft history ../meu-repo     # como a estrutura evoluiu ao longo dos commits
```

Todo comando aceita `--json` (saída determinística) e `--help`.

## Interface

`structcraft ui <pasta>` sobe um servidor local (só em `127.0.0.1`) e abre a interface:

- **Matriz** de dependências hierárquica: expanda pastas na própria matriz; a ordem é levelizada (consumidores em cima, base embaixo). Células vermelhas abaixo da diagonal são dependências "para cima", ou seja, ciclos. Clique numa célula para ver os arquivos e linhas que a compõem.
- **Mapa nivelado**: os filhos de uma pasta dispostos por nível, com as setas que quebram a levelização em destaque.
- **Vizinhança**: quem usa o item selecionado e do que ele depende.
- **Camadas**: as camadas do `structcraft.yml`, com as dependências permitidas e as violações.
- **Achados**: ciclos (com o corte sugerido), violações, excesso de complexidade e problemas da extração.
- **Evolução**: ciclos, violações, excesso e tamanho commit a commit, com o que melhorou e o que piorou. Aparece depois de rodar `structcraft history` (veja abaixo).
- **Simulação**: mova, renomeie, mescle, extraia ou corte dependências num modelo virtual e veja ciclos, violações e excesso antes e depois. Exporte o plano em Markdown e JSON.

No modo `ui`, clique em `arquivo:linha` para abrir no VS Code (`code -g`; troque com `STRUCTCRAFT_EDITOR`). Busca rápida com `Ctrl+K`. A interface tem tema claro e escuro e segue o tema do sistema.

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
| `rules-check`               | Regras de arquitetura do `structcraft.yml` (`--fail-on`)             |
| `simulate --actions <json>` | Antes/depois de ações virtuais e plano em Markdown                   |
| `baseline-save`             | Grava o estado atual como baseline                                   |
| `check`                     | Gate de CI: falha só com regressões em relação ao baseline           |
| `compare --base <pasta>`    | Compara com outra versão (base do PR) e lista o que piorou           |
| `report`                    | Relatório HTML autocontido                                           |
| `history`                   | Evolução das métricas ao longo dos commits do git                    |
| `ui`                        | Interface num servidor local                                         |
| `commands`                  | Lista os comandos e seus schemas                                     |

IDs de item seguem o formato `<repo>:<caminho>`, por exemplo `api:src/modules/pedidos`. Os comandos que analisam aceitam `--model .structcraft/model.json` para reaproveitar uma varredura.

## Evolução ao longo dos commits

`structcraft history` responde se a arquitetura está melhorando: analisa uma amostra de commits do git e mostra, commit a commit, ciclos, itens em ciclos, maior ciclo, violações, excesso de complexidade, arquivos e dependências.

```bash
structcraft history ../meu-repo                        # até 20 commits espalhados pela história de HEAD
structcraft history ../meu-repo --max 50 --since 2026-01-01
structcraft history ../meu-repo --range v1.0..main     # só um intervalo
structcraft history ../meu-repo --out evolucao.html    # interface aberta na aba Evolução
```

- **Amostra**: segue a linha principal (`--first-parent`, cada merge é um ponto) e escolhe até `--max` commits espaçados por igual, sempre com o primeiro e o último.
- **Regras**: por padrão o `structcraft.yml` de hoje vale para todos os commits, para comparar igual com igual. `--config commit` usa o de cada commit.
- **Rapidez**: cada commit é extraído numa pasta temporária com um índice próprio do git; o seu repositório, branch e working tree não são tocados. Commits em que a pasta analisada não mudou reaproveitam o resultado, e as métricas ficam em `.structcraft/history.json`, então a próxima execução só analisa commits novos (`--no-cache` desliga). Esse arquivo é cache local: deixe-o no `.gitignore`.
- **Interface**: depois de um `history`, o `structcraft ui` e o `structcraft report` mostram a aba **Evolução** com a última série.
- **CI**: em clone raso só há parte do histórico; use `fetch-depth: 0` no `actions/checkout`. O workspace precisa estar inteiro num único repositório git.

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
  - id: modulos-isolados
    forbid: { from: 'src/modules/*/**', to: 'src/modules/*/**', unlessSameModule: true }
    reason: módulos se comunicam só por contratos em shared
  - forbid: { from: 'src/shared/**', to: 'src/modules/**' }
  - id: sem-ciclos
    noCycles: 'src/**' # ciclos proibidos neste escopo
    severity: warning # error (padrão) falha o CI; warning só avisa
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

### Regras de arquitetura

Cada camada pode trocar a regra de ordem por uma lista explícita, para arquiteturas que não são uma pilha (hexagonal, clean):

```yaml
layers:
  - name: ui
    match: ['src/ui/**']
    mayDependOn: [application, domain]
  - name: domain
    match: ['src/domain/**']
    mayDependOn: [] # não depende de ninguém
```

Formato completo, validação, saída JSON do `rules-check` e quando usar `rules-check` ou `check`: [`docs/regras-de-arquitetura.md`](docs/regras-de-arquitetura.md). Para autocompletar e validar o arquivo no editor, ponha na primeira linha:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/vinigomes/structcraft/main/schema/structcraft.schema.json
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

Cada comando vira uma tool `structcraft_<comando>`, para o Claude, o ChatGPT ou outro agente analisar a estrutura, investigar e simular refatorações.

| Onde                | Como conectar                                                                      | Código analisado                 |
| ------------------- | ---------------------------------------------------------------------------------- | -------------------------------- |
| **Claude Code**     | plugin `structcraft` (abaixo)                                                      | o projeto aberto, na sua máquina |
| **Claude Desktop**  | extensão de um clique (`.mcpb`)                                                    | a pasta que você escolher        |
| **ChatGPT**         | conector com a URL do MCP online                                                   | repositórios públicos do GitHub  |
| **Outros clientes** | registro oficial de MCP (`io.github.vinigomes/structcraft`) ou configuração manual | os dois                          |

### Claude Code (plugin)

```
/plugin marketplace add vinigomes/structcraft
/plugin install structcraft@structcraft
```

O plugin traz o servidor MCP local (via `npx structcraft@<versão> mcp`, na pasta do projeto, com a versão fixada a cada release), uma skill que ensina o Claude a usar as tools quando você pergunta sobre dependências, ciclos ou camadas, e o comando `/structcraft:revisar-arquitetura [pasta]`. Requer Node 22 ou mais novo. Detalhes em [`integrations/claude-code`](integrations/claude-code/README.md).

Para o diretório de plugins do Claude há uma versão só com a skill e o comando, sem o servidor embutido, em [`integrations/claude-directory`](integrations/claude-directory/README.md): o diretório só aceita servidor local de organizações verificadas. Sem as tools, essa versão indica o plugin completo acima, que traz a mesma skill e o mesmo comando.

### Claude Desktop (extensão de um clique)

1. Baixe o `structcraft-<versão>.mcpb` nas [Releases](https://github.com/vinigomes/structcraft/releases).
2. Dê dois cliques no arquivo (ou arraste para Configurações → Extensões) e clique em **Instalar**.
3. Escolha a **Pasta do projeto** que o Claude vai analisar por padrão.

A extensão leva o servidor inteiro num arquivo só e roda com o Node que o próprio Claude Desktop traz: não precisa instalar nada. Para gerar o `.mcpb` a partir do código: `npm run build && npm run build:mcpb` (sai em `dist/`).

### ChatGPT (MCP online)

O ChatGPT conecta servidores MCP remotos, então usa o MCP online, que analisa **repositórios públicos do GitHub**:

1. No ChatGPT na web, abra **Plugins**, clique em **+** e escolha **Add custom MCP server**.
2. Dê um nome (ex.: StructCraft) e, em **Server URL**, cole `https://structcraft.onrender.com/mcp`.
3. Em autenticação, escolha **No authentication**.
4. Confirme o aviso de risco (**I understand and want to continue**), clique em **Create as a plugin** e instale o plugin.
5. Numa conversa, digite `@`, escolha o StructCraft e peça, por exemplo: "analise os ciclos de expressjs/express".

As tools do modo online se declaram somente leitura, então o ChatGPT não pede confirmação a cada chamada. Em workspaces de empresa, o administrador pode precisar liberar servidores MCP personalizados. O serviço gratuito dorme quando fica parado: a primeira chamada pode levar um minuto.

### Configuração manual (MCP local)

Para outros clientes, ou para o Claude Desktop sem a extensão, deixe o StructCraft gerar o trecho com os caminhos certos da sua máquina:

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

Para o Claude Code, o mesmo comando mostra a linha `claude mcp add ...` pronta. O servidor também roda direto com `structcraft mcp <pasta>` ou `npx -y structcraft mcp <pasta>`.

### MCP online (repositórios públicos)

O serviço online expõe o MCP por HTTP em `https://structcraft.onrender.com/mcp` (Streamable HTTP, sem sessão e sem login). Cada tool recebe `repo` (`dono/repo` ou URL do GitHub) em vez de uma pasta, e `structcraft_open_ui` devolve o link da interface do repositório.

- **Claude (web/desktop):** Configurações → Conectores → Adicionar conector personalizado → cole a URL.
- **Claude Code:** `claude mcp add --transport http structcraft https://structcraft.onrender.com/mcp`.
- **ChatGPT:** veja acima.

Para repositórios privados use o MCP local: o online não tem acesso a eles, de propósito.

### Registro oficial de MCP

O `server.json` descreve o StructCraft para o [registro oficial de MCP](https://registry.modelcontextprotocol.io) (`io.github.vinigomes/structcraft`), com o pacote npm (local) e o MCP online. O `npm version` sincroniza a versão do `server.json`, da extensão e do plugin; depois de publicar a versão no npm, o workflow **Integrações de IA** (Run workflow → registro) publica no registro.

## Serviço online (hospedar)

`structcraft serve` sobe o site, a análise de repositórios públicos (`/r/<dono>/<repo>`) e o MCP (`/mcp`). O `Dockerfile` roda em qualquer host de containers; o `render.yaml` publica no plano gratuito do Render (New → Blueprint → este repositório).

```bash
structcraft serve --port 8080           # local
docker build -t structcraft . && docker run -p 10000:10000 structcraft
```

Variáveis: `PORT`, `STRUCTCRAFT_PUBLIC_URL`, `STRUCTCRAFT_MAX_FILES` (2500 na imagem), `STRUCTCRAFT_MAX_MB` (80), `STRUCTCRAFT_CLONE_TIMEOUT_MS`, `STRUCTCRAFT_CACHE_SIZE`, `STRUCTCRAFT_CACHE_TTL_MS`. Há limite de 20 análises novas por IP por hora. O clone é raso, sem links simbólicos, hooks nem protocolos locais.

### Login com GitHub, GitLab e Bitbucket (repositórios privados)

Com as variáveis abaixo, o `/mcp` passa a exigir login: o StructCraft vira o servidor de autorização OAuth 2.1 do próprio MCP (metadados em `/.well-known/oauth-protected-resource` e `/.well-known/oauth-authorization-server`, PKCE S256, clientes por documento CIMD ou registro dinâmico) e a pessoa entra pelo GitHub App do StructCraft. Sem elas, o serviço segue anônimo, só com repositórios públicos.

- `STRUCTCRAFT_GITHUB_CLIENT_ID` e `STRUCTCRAFT_GITHUB_CLIENT_SECRET`: do GitHub App (permissões só de leitura: Contents e Metadata; callback `<url pública>/auth/callback/github`).
- `STRUCTCRAFT_GITHUB_APP_SLUG`: nome curto do app, para o link de instalação.
- `STRUCTCRAFT_GITLAB_CLIENT_ID` e `STRUCTCRAFT_GITLAB_CLIENT_SECRET` (opcionais): do aplicativo OAuth no gitlab.com (confidencial; escopos `read_user`, `read_api` e `read_repository`; callback `<url pública>/auth/callback/gitlab`). Com eles, dá para entrar também com o GitLab. Instâncias próprias do GitLab ainda não são aceitas.
- `STRUCTCRAFT_BITBUCKET_CLIENT_ID` e `STRUCTCRAFT_BITBUCKET_CLIENT_SECRET` (opcionais): key e secret de um OAuth consumer do Bitbucket Cloud (permissões Account: Read e Repositories: Read; callback `<url pública>/auth/callback/bitbucket`). Com eles, dá para entrar também com o Bitbucket. Bitbucket Data Center ainda não é aceito.
- `STRUCTCRAFT_AUTH_KEY`: chave do serviço em base64, com 32 bytes ou mais (`openssl rand -base64 32`). Cifra os tokens de cada site e assina os links da interface.
- `--public-url` (ou `STRUCTCRAFT_PUBLIC_URL`) é obrigatória com login: é o emissor dos tokens.

Com login, cada resultado fica na conta de quem pediu, o acesso ao repositório é reconferido no GitHub antes de servir um resultado guardado, e `structcraft_open_ui` devolve um link pessoal válido por 15 minutos. Duas tools só existem com login: `structcraft_list_repos` lista os repositórios que a pessoa deu ao app (com filtro por nome) e `structcraft_account` mostra a conta e o link para instalar o app em mais repositórios. Pelo navegador, a página `/conta` faz o mesmo sem assistente: a pessoa entra com o GitHub, vê a lista dos repositórios, filtra por nome e abre a análise de cada um no link pessoal. A sessão do navegador dura 12 horas, num cookie só HTTP, e sai pelo botão Sair. Com o GitLab ligado, a pessoa entra com qualquer um dos dois e, já dentro da `/conta`, conecta o outro na mesma conta; a lista junta os repositórios do GitHub (`dono/repo`) e os projetos do GitLab de que ela é membro (`gitlab.com/grupo/projeto`, com subgrupos), e as tools aceitam os dois formatos. Com o Bitbucket ligado, entram também os repositórios dos workspaces de que a pessoa é membro (`bitbucket.org/workspace/repo`); repositórios compartilhados só com ela, em workspaces de que não é membro, podem não aparecer na lista, mas abrem pelo endereço. Se o usuário do GitLab ou do Bitbucket já for de outra conta do StructCraft, a sessão passa para essa conta em vez de juntar as duas. O token de cada site só vai para o clone por variável de ambiente do git, restrito a `https://github.com/`, `https://gitlab.com/` ou `https://bitbucket.org/`. Rodando com `structcraft serve`, as contas ficam na memória do processo e reiniciar desconecta todo mundo; na AWS, ficam no DynamoDB (veja `infra/README.md`).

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
