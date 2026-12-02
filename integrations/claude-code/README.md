# Plugin do StructCraft para o Claude Code

Conecta o servidor MCP do [StructCraft](https://github.com/vinigomes/structcraft) ao Claude Code e ensina o Claude a usá-lo.

O que vem no plugin:

- **Servidor MCP `structcraft`** (local, via `npx structcraft@<versão> mcp`): as tools `structcraft_*` analisam o projeto aberto. Nada sai da sua máquina.
- **Skill `structcraft`**: o Claude usa as tools sozinho quando você pergunta sobre dependências, ciclos, camadas ou impacto de uma refatoração.
- **Comando `/structcraft:revisar-arquitetura [pasta]`**: revisão completa com prioridades e simulação das correções.

## Instalar

Requer Node 22 ou mais novo.

```
/plugin marketplace add vinigomes/structcraft
/plugin install structcraft@structcraft
```

Ou pelo terminal:

```bash
claude plugin marketplace add vinigomes/structcraft
claude plugin install structcraft@structcraft
```

Na primeira vez o `npx` baixa o pacote `structcraft` do npm, então a primeira chamada demora um pouco mais.
