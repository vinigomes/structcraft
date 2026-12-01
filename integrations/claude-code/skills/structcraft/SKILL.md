---
name: structcraft
description: Analisa a estrutura e a arquitetura de um projeto TypeScript/JavaScript com as tools do StructCraft. Use quando o usuário perguntar sobre dependências entre módulos ou pastas, ciclos/dependências circulares, camadas e quem pode depender de quem, acoplamento, "onde a arquitetura dói", o impacto de mover ou extrair código, ou pedir uma revisão de arquitetura (em inglês também: architecture review, dependency cycles, layering, coupling, refactoring impact).
---

# StructCraft: análise de estrutura

As tools `structcraft_*` (servidor MCP `structcraft` deste plugin) leem o código do projeto aberto e devolvem JSON determinístico. Sem `path`, analisam a pasta do projeto; passe `path` para outro repo ou subpasta.

## Fluxo

1. **Visão geral:** `structcraft_scan`. Guarde o `modelPath` devolvido e passe-o como `model` nas chamadas seguintes, para não varrer o código de novo.
2. **Problemas:** `structcraft_cycles` (ciclos em todos os níveis, com a aresta sugerida para cortar), `structcraft_rules_check` (violações de camadas do `structcraft.yml`) e `structcraft_excess` (pastas com excesso de complexidade).
3. **Investigar:** `structcraft_tree` para descobrir os IDs (`<repo>:<caminho>`, ex.: `api:src/billing`), depois `structcraft_deps` (quem usa e do que depende) e `structcraft_matrix` ou `structcraft_levels` (ordem levelizada dos filhos de uma pasta).
4. **Antes de propor uma refatoração:** monte as ações (mover, renomear, mesclar, extrair, cortar) e rode `structcraft_simulate`. Só recomende o que a simulação mostrar que reduz ciclos, violações ou excesso, e mostre o antes/depois.

## Como responder

- Comece pelo que mais dói (ciclos e violações) e diga onde cortar, com arquivo e linha quando a tool devolver.
- Cite os números que vieram das tools; não estime o que não foi medido.
- Para o usuário explorar sozinho, sugira `npx structcraft ui .` (interface com matriz e mapa nivelado) ou a tool `structcraft_report`, que gera um HTML offline.
- O StructCraft hoje entende TypeScript/JavaScript. Em outra linguagem, diga isso em vez de forçar a análise.
