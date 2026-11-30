# AGENTS.md — StructCraft

Instruções para agentes de código (Claude Code, Codex etc.) trabalhando neste repositório.

## Contexto

StructCraft é uma ferramenta de análise de estrutura/arquitetura de código (Matriz de dependências, Mapa Nivelado, ciclos, regras de camadas, simulação de refatoração, gate de CI). A fonte de verdade do que construir é `SPEC.md`. Leia a seção do marco atual antes de qualquer tarefa.

## Regras inegociáveis

1. **Clean-room.** Nunca baixe, descompile ou consulte binários/código do Structure101. Não use os nomes "Structure101", "LSM", "XS" nem a identidade visual dele. Conceitos genéricos (DSM, levelização, SCC) são livres.
2. **Sem código real de terceiros no repo.** Fixtures são sintéticas. Repos reais só são lidos em execução local, fora do controle de versão.
3. **Nunca exponha credenciais.** Toda URL lida de `.gitmodules`, `.npmrc`, `package.json` ou remotes git passa por `redactUrl()` antes de ir para log, modelo, saída de comando, relatório ou mensagem de commit.
4. **Determinismo.** Mesma entrada → mesma saída byte a byte. Ordene coleções por ID antes de serializar.
5. **Todo recurso é um comando.** Nada de lógica só na UI ou só no CLI: implemente em `core/commands`, registre, e CLI/MCP/UI consomem.

## Stack

- Node 22+, TypeScript estrito (`strict: true`, sem `any` implícito).
- `ts-morph` para parsing/resolução; `zod` para schemas de entrada/saída dos comandos.
- Testes: `vitest`. Golden files em `tests/golden/`.
- MCP: `@modelcontextprotocol/sdk` (stdio).
- UI: React + Vite em `app/` (um único HTML autocontido), usando `core/analysis` direto no navegador. Casca desktop em `app/src-tauri` (Tauri 2).
- `core/analysis` e `core/model` rodam no navegador: nada de `node:*`, ts-morph ou fs ali (há teste garantindo).

## Estrutura

```
core/
  model/        # Node, Edge, agregação
  extract/      # parser TS + resolução de aliases/barris/submodules
  frameworks/   # extratores: modular, angular, express
  analysis/     # ciclos, levelização, excesso, regras, simulação
  commands/     # registro único (um arquivo por comando)
cli/            # adaptador CLI
mcp/            # adaptador MCP
app/            # interface React (src/) e casca Tauri (src-tauri/)
fixtures/       # projetos sintéticos de teste
tests/
```

## Fluxo de trabalho

1. Pegue a próxima tarefa do marco atual em `SPEC.md` §10.
2. Escreva primeiro o teste (fixture + golden esperado).
3. Implemente até o teste passar.
4. Rode a verificação completa: `npm run lint && npm run typecheck && npm test`.
5. Valide pelo próprio comando: rode `structcraft <comando> fixtures/<x> --json` e confira a saída contra o golden — não declare pronto sem isso.
6. Commits pequenos, mensagem em português no imperativo (`Adiciona extrator do @Component`).

## Padrões de código

- Funções puras em `analysis/`; I/O só em `extract/` e adaptadores.
- IDs de nó: `"<repo>:<caminho-relativo>[#<símbolo>]"`, sempre com `/`.
- Erros de parse não abortam o scan: viram achado `parse-error` com arquivo:linha.
- Desempenho: nada de O(n²) sobre arestas no caminho quente; use mapas de adjacência.

## Particularidades da stack analisada (ver SPEC §3)

- DI por decorators (pacotes `*/modular`, extrator `modular`): dependências vêm dos decorators (`injects`, `provides`, `imports`, `children`, `resolver`), muitas vezes **sem tipo** no construtor. Extraia do decorator, não do construtor.
- Aliases existem em dois lugares (`tsconfig.paths` e `_moduleAliases`); resolva os dois e reporte divergência.
- `src/shared` costuma ser git submodule: trate como nó `submodule`.

## Quando parar e perguntar

- Mudança no modelo de dados (`Node`/`Edge`) ou no formato de `structcraft.yml`.
- Qualquer decisão listada em `SPEC.md` §12.
- Teste golden precisando ser regenerado por motivo que não seja a tarefa atual.
