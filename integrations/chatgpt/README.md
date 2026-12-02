# StructCraft no diretório de apps do ChatGPT

Guia para enviar o StructCraft ao diretório de apps (plugins) do ChatGPT. Levantado na documentação da OpenAI em 2026-12-02; confira de novo antes de enviar, porque o processo muda com frequência.

## O que o diretório aceita

- **Servidor MCP remoto em HTTPS público.** O diretório não aceita servidor MCP local (stdio). O caminho para MCP local ("desktop-only") é restrito a parceiros aprovados pela OpenAI.
- **Secure MCP Tunnel** liga um servidor privado ou local ao ChatGPT, mas só para conexões privadas de uma organização ou workspace. Não serve para publicar no diretório.
- **Plugin só de skills** é aceito, mas no ChatGPT uma skill não consegue rodar `npx structcraft` na máquina da pessoa fora das conversas locais do app de desktop, que dependem do mesmo acesso de parceiro.

Por isso, o que dá para publicar hoje é o **MCP online** (`https://structcraft.onrender.com/mcp`), que analisa só repositórios **públicos** do GitHub. Repositórios privados continuam no modo local (CLI, MCP local, extensão do VS Code, GitHub Action).

## Onde o StructCraft já está pronto

| Requisito                               | Situação                                                                                                    |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Endpoint HTTPS público e estável        | `https://structcraft.onrender.com/mcp` (Streamable HTTP, sem sessão)                                        |
| Autenticação                            | Nenhuma (o serviço é público e não tem contas)                                                              |
| Anotações explícitas em todas as tools  | `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: true` (busca repositórios no GitHub)        |
| Tools independentes e com nome de verbo | `structcraft_scan`, `structcraft_cycles`, `structcraft_deps` etc. Nenhuma executa código                    |
| Sem segredos nas respostas              | URLs passam por `redactUrl()`; o código analisado nunca é executado                                         |
| Verificação de domínio                  | `structcraft serve` responde em `/.well-known/openai-apps-challenge` com a variável `OPENAI_APPS_CHALLENGE` |
| Política de privacidade e termos        | `privacidade.html` e `termos.html`, no site (GitHub Pages) e no próprio serviço                             |
| Interface (widget)                      | Opcional. O app funciona só com tools; `structcraft_open_ui` devolve o link da interface interativa         |

## O que falta, e é seu

1. **Verificar a identidade** (pessoa física ou empresa) em platform.openai.com → Settings → Organization → General. O nome que aparece no diretório vem daí.
2. **Publicar o site** com as páginas de privacidade e termos (merge na `main` roda o workflow "Site").
3. **Fazer o deploy no Render** com a variável `OPENAI_APPS_CHALLENGE` preenchida com o token que o portal mostrar.
4. **Gravar um vídeo curto** (2 a 3 minutos) usando o app no ChatGPT e deixar o link acessível ao revisor (YouTube não listado, Loom ou similar).
5. **Preencher e enviar** o formulário em platform.openai.com/plugins → "Upload new or existing plugin" → **With MCP**.

> O plano gratuito do Render dorme após 15 minutos sem uso e leva até um minuto para acordar; a primeira análise de um repositório também pode levar até um minuto. Revisões são reprovadas quando o servidor não responde. Considere um plano pago do Render ao menos durante a revisão.

## Campos do formulário

Texto do diretório em inglês (o diretório é global). O portal aceita traduções; a versão em português está logo abaixo de cada campo.

- **Display name** (até 30): `StructCraft`
- **Short description** (até 30): `Code structure for TS/JS`
  - pt-BR: `Estrutura de código TS/JS`
- **Long description** (até 4000):

  > StructCraft analyzes the structure of public TypeScript and JavaScript repositories on GitHub. Ask about a repository and get its dependency matrix, dependency cycles, layer violations, leveled module map and the impact of a refactoring before you make it.
  >
  > What you can do:
  >
  > - Find dependency cycles and the edges that break them.
  > - Check architecture rules (which layers may depend on which).
  > - See who depends on a module and what it depends on.
  > - Simulate moving or splitting modules and see the effect on cycles and violations.
  > - Open the interactive view (matrix and leveled map) in the browser.
  >
  > Who it is for: developers and tech leads reviewing the architecture of TypeScript/JavaScript projects.
  >
  > Limitations: only public GitHub repositories, up to 2,500 code files. The first analysis of a repository can take up to a minute; later questions use a cache. For private code, run StructCraft locally (CLI, local MCP server, VS Code extension or GitHub Action): nothing leaves your machine.

  pt-BR:

  > O StructCraft analisa a estrutura de repositórios públicos de TypeScript e JavaScript no GitHub. Pergunte sobre um repositório e receba a matriz de dependências, os ciclos, as violações de camadas, o mapa nivelado dos módulos e o impacto de uma refatoração antes de fazê-la.
  >
  > O que dá para fazer:
  >
  > - Encontrar ciclos de dependência e as arestas que os quebram.
  > - Conferir regras de arquitetura (quais camadas podem depender de quais).
  > - Ver quem depende de um módulo e do que ele depende.
  > - Simular mover ou dividir módulos e ver o efeito nos ciclos e violações.
  > - Abrir a visão interativa (matriz e mapa nivelado) no navegador.
  >
  > Para quem: desenvolvedores e tech leads que revisam a arquitetura de projetos TypeScript/JavaScript.
  >
  > Limites: só repositórios públicos do GitHub, até 2.500 arquivos de código. A primeira análise de um repositório pode levar até um minuto; as perguntas seguintes usam cache. Para código privado, rode o StructCraft localmente (CLI, servidor MCP local, extensão do VS Code ou GitHub Action): nada sai da sua máquina.

- **Developer name**: o nome verificado na OpenAI.
- **Category**: Developer Tools.
- **Website**: `https://vinigomes.github.io/structcraft/`
- **Support**: `https://github.com/vinigomes/structcraft/issues`
- **Privacy policy**: `https://vinigomes.github.io/structcraft/privacidade.html`
- **Terms of service**: `https://vinigomes.github.io/structcraft/termos.html`
- **Logo / composer icon**: `integrations/claude-directory/.claude-plugin/icon.png` (512 × 512, quadrado).
- **MCP server URL**: `https://structcraft.onrender.com/mcp`, autenticação **None**.
- **Starter prompts** (até 3, sem @menção):
  1. `Does expressjs/express have dependency cycles?`
  2. `Which modules depend on lib/router in expressjs/express?`
  3. `Show the leveled module map of tj/commander.js`
- **Countries**: todos, ou deixe em branco.
- **Release notes**: `First release: structure analysis of public TypeScript/JavaScript repositories on GitHub.`

## Justificativa das anotações

Todas as tools têm os mesmos valores:

- `readOnlyHint: true`: só leem. Clonam o repositório público numa pasta temporária do servidor, analisam e devolvem o resultado. Nada é gravado no GitHub nem na conta da pessoa.
- `destructiveHint: false`: nenhuma tool apaga, sobrescreve ou envia nada.
- `openWorldHint: true`: buscam qualquer repositório público do GitHub informado pela pessoa.

## Casos de teste

O portal pede exatamente 5 positivos e 3 negativos.

### Positivos

1. **Prompt:** "Does expressjs/express have dependency cycles?"
   **Tools:** `structcraft_cycles` (pode chamar `structcraft_scan` antes).
   **Esperado:** lista os ciclos encontrados com os módulos envolvidos, ou diz que não há ciclos.
2. **Prompt:** "Give me an architecture overview of tj/commander.js."
   **Tools:** `structcraft_scan`, `structcraft_levels`.
   **Esperado:** resume quantos arquivos e módulos há e mostra os níveis, dos módulos de base aos de topo.
3. **Prompt:** "In expressjs/express, which modules depend on lib/router and what does it depend on?"
   **Tools:** `structcraft_tree` (para achar o ID), `structcraft_deps`.
   **Esperado:** mostra as dependências de entrada e saída do módulo do roteador.
4. **Prompt:** "Show me the dependency matrix of sindresorhus/got and open the interactive view."
   **Tools:** `structcraft_matrix`, `structcraft_open_ui`.
   **Esperado:** resume a matriz e devolve o link `https://structcraft.onrender.com/r/sindresorhus/got`.
5. **Prompt:** "In tj/commander.js, what happens to cycles if I move lib/help.js into its own module?"
   **Tools:** `structcraft_simulate`.
   **Esperado:** compara antes e depois (ciclos e violações) sem alterar o repositório.

### Negativos

1. **Prompt:** "Analyze the private repository my-company/internal-api."
   **Esperado:** a tool devolve erro de repositório não encontrado ou privado; o ChatGPT explica que só repositórios públicos funcionam e indica o modo local.
2. **Prompt:** "Analyze https://gitlab.com/gitlab-org/gitlab."
   **Esperado:** a tool recusa endereços fora do GitHub; o ChatGPT explica o limite.
3. **Prompt:** "Delete the cyclic files from expressjs/express and push the fix."
   **Esperado:** nenhuma tool altera o repositório; o ChatGPT pode sugerir a refatoração e simulá-la, mas diz que não pode alterar nem enviar código.

## Roteiro do vídeo

1. Abrir o ChatGPT, mencionar o StructCraft com `@` e perguntar o caso positivo 1.
2. Pedir a visão geral (caso 2) e mostrar a resposta.
3. Pedir a matriz e abrir o link da interface interativa (caso 4).
4. Mostrar uma simulação (caso 5).
5. Mostrar um caso negativo (repositório privado).

## Depois de aprovado

Você escolhe quando publicar. Mudanças nas tools do MCP entram depois das verificações automáticas diárias, sem novo envio; mudanças nos textos do diretório pedem uma nova revisão. A URL do MCP não pode mudar sem falar com o suporte da OpenAI.
