# StructCraft para VS Code

A estrutura do seu código TypeScript/JavaScript dentro do editor: ciclos de dependência e violações de
camadas aparecem como avisos na linha do import, e a matriz de dependências abre num painel ao lado.

Usa o mesmo núcleo do [CLI `structcraft`](https://www.npmjs.com/package/structcraft), então os avisos
batem com o que o gate de CI e o servidor MCP mostram.

## O que faz

- **Avisos no editor.** Cada dependência que fecha um ciclo (o corte sugerido) e cada violação de regra de
  arquitetura vira um aviso no arquivo, na linha do import, e aparece no painel Problemas.
- **Matriz de estrutura.** `StructCraft: Abrir matriz de estrutura` abre a interface completa: matriz de
  dependências levelizada, mapa nivelado, camadas, achados e simulação de refatoração. Clicar numa
  dependência abre o arquivo na linha certa.
- **No tema do editor.** O painel segue o tema do VS Code (claro, escuro ou alto contraste) e troca junto
  com ele.
- **Sempre atualizado.** Analisa ao abrir a pasta e de novo ao salvar, em segundo plano.
- **Barra de status** com o resumo (ciclos e violações); um clique abre a matriz.

## Regras de arquitetura

Sem configuração, valem as camadas padrão. Para definir as suas, crie um `structcraft.yml` na raiz do
projeto (veja a [documentação](https://vinigomes.github.io/structcraft/)). A extensão relê o arquivo
quando ele é salvo.

## Comandos

| Comando                                        | O que faz                               |
| ---------------------------------------------- | --------------------------------------- |
| `StructCraft: Analisar estrutura do workspace` | Analisa todas as pastas abertas         |
| `StructCraft: Abrir matriz de estrutura`       | Abre o painel da pasta do arquivo atual |
| `StructCraft: Limpar avisos`                   | Remove os avisos até a próxima análise  |

## Configurações

| Configuração                         | Padrão    | Descrição                                                                            |
| ------------------------------------ | --------- | ------------------------------------------------------------------------------------ |
| `structcraft.path`                   | `""`      | Pasta do repo/workspace ou o `structcraft.yml`, relativo à pasta aberta              |
| `structcraft.analyzeOnOpen`          | `true`    | Analisa ao abrir uma pasta com `tsconfig.json`, `jsconfig.json` ou `structcraft.yml` |
| `structcraft.analyzeOnSave`          | `true`    | Reanalisa ao salvar arquivos JS/TS ou de configuração                                |
| `structcraft.severity.cycles`        | `warning` | Gravidade dos avisos de ciclo                                                        |
| `structcraft.severity.rules`         | `warning` | Gravidade dos avisos de violação de regra                                            |
| `structcraft.showExtractionFindings` | `true`    | Mostra também erros de parse e credenciais em configuração                           |

## Privacidade

A análise roda inteira na sua máquina. Nada do seu código sai do editor.

## Licença

MIT ou Apache 2.0, à sua escolha.
