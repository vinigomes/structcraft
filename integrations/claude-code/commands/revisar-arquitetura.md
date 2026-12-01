---
description: Revisão de arquitetura do projeto com o StructCraft (ciclos, camadas, excesso e o que atacar primeiro)
argument-hint: '[pasta]'
---

Faça uma revisão de arquitetura de `$ARGUMENTS` (se vazio, do projeto atual) com as tools do StructCraft, seguindo a skill `structcraft`:

1. Rode `structcraft_scan` e reaproveite o `modelPath` nas chamadas seguintes.
2. Levante ciclos (`structcraft_cycles`), violações de camadas (`structcraft_rules_check`) e excesso de complexidade (`structcraft_excess`).
3. Para os dois ou três problemas mais graves, investigue com `structcraft_deps` e `structcraft_matrix` e simule a correção com `structcraft_simulate`.

Responda com:

- um resumo de duas ou três linhas sobre a saúde da estrutura;
- os problemas em ordem de prioridade, cada um com onde está (arquivo:linha quando houver) e a correção sugerida;
- o antes/depois da simulação de cada correção;
- se o projeto não tem `structcraft.yml`, uma proposta de camadas para começar.

Não altere arquivos do projeto nesta revisão.
