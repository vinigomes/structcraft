---
name: structcraft
description: "Analisa a estrutura e a arquitetura de um projeto TypeScript/JavaScript com o StructCraft, que roda na máquina do usuário. Use quando o usuário perguntar sobre dependências entre módulos ou pastas, ciclos ou dependências circulares, camadas e quem pode depender de quem, acoplamento, onde a arquitetura dói, o impacto de mover ou extrair código, ou pedir uma revisão de arquitetura (em inglês também: architecture review, dependency cycles, layering, coupling, refactoring impact)."
---

# StructCraft: análise de estrutura

O StructCraft lê o código do projeto **na máquina do usuário** e devolve JSON determinístico pelas tools `structcraft_*` do servidor MCP `structcraft`. Funciona em repositórios locais e privados; nada do código sai da máquina.

## Primeiro: o servidor MCP está instalado?

Este plugin traz a skill e o comando, mas não o servidor. Veja se as tools `structcraft_*` (por exemplo `structcraft_scan`) estão disponíveis.

**Se não estiverem**, não tente analisar o código por conta própria. Explique ao usuário que falta instalar o servidor local, que precisa do Node 22 ou mais novo, e mostre o comando:

```bash
claude mcp add --scope user structcraft -- npx -y structcraft mcp
```

- Ele vale para todos os projetos e analisa a pasta em que o Claude Code foi aberto. Na primeira vez, o `npx` baixa o pacote `structcraft` do npm.
- Depois de instalar, o usuário precisa reiniciar o Claude Code (ou recarregar em `/mcp`) para as tools aparecerem.
- Rode o comando só se o usuário pedir; ele altera a configuração do Claude Code dele.
- Quem preferir o plugin completo, com o servidor já incluso, instala pelo marketplace do repositório (`claude plugin marketplace add vinigomes/structcraft` e `claude plugin install structcraft@structcraft`) e desinstala este, para não ficar com a skill duplicada.

**Se estiverem**, siga o fluxo abaixo.

## Fluxo

Sem `path`, as tools analisam a pasta do projeto; passe `path` para outro repo ou subpasta.

1. **Visão geral:** `structcraft_scan`. Guarde o `modelPath` devolvido e passe-o como `model` nas chamadas seguintes, para não varrer o código de novo.
2. **Problemas:** `structcraft_cycles` (ciclos em todos os níveis, com a aresta sugerida para cortar), `structcraft_rules_check` (violações de camadas do `structcraft.yml`) e `structcraft_excess` (pastas com excesso de complexidade).
3. **Investigar:** `structcraft_tree` para descobrir os IDs (`<repo>:<caminho>`, ex.: `api:src/billing`), depois `structcraft_deps` (quem usa e do que depende) e `structcraft_matrix` ou `structcraft_levels` (ordem levelizada dos filhos de uma pasta).
4. **Antes de propor uma refatoração:** monte as ações (mover, renomear, mesclar, extrair, cortar) e rode `structcraft_simulate`. Só recomende o que a simulação mostrar que reduz ciclos, violações ou excesso, e mostre o antes/depois.

## Como responder

- Comece pelo que mais dói (ciclos e violações) e diga onde cortar, com arquivo e linha quando a tool devolver.
- Cite os números que vieram das tools; não estime o que não foi medido.
- Para o usuário explorar sozinho, sugira `npx structcraft ui .` (interface com matriz e mapa nivelado) ou a tool `structcraft_report`, que gera um HTML offline.
- O StructCraft hoje entende TypeScript/JavaScript. Em outra linguagem, diga isso em vez de forçar a análise.
