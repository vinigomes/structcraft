# Plugin do StructCraft para o Claude Code (diretório)

Versão do plugin publicada no diretório de plugins do Claude. Traz a skill e o comando do [StructCraft](https://github.com/vinigomes/structcraft); o servidor MCP, que roda na sua máquina, é instalado à parte.

O que vem no plugin:

- **Skill `structcraft`**: o Claude usa as tools do StructCraft quando você pergunta sobre dependências, ciclos, camadas ou impacto de uma refatoração. Se o servidor ainda não estiver instalado, o Claude mostra como instalar.
- **Comando `/structcraft:revisar-arquitetura [pasta]`**: revisão completa com prioridades e simulação das correções.

## Instalar o servidor MCP

Requer Node 22 ou mais novo. Um comando, uma vez, vale para todos os projetos:

```bash
claude mcp add --scope user structcraft -- npx -y structcraft mcp
```

Reinicie o Claude Code. As tools `structcraft_*` analisam a pasta aberta, inclusive repositórios privados; nada do código sai da sua máquina.

## Plugin completo

O marketplace do repositório tem a versão com o servidor já incluso. Use uma das duas, não as duas juntas:

```bash
claude plugin marketplace add vinigomes/structcraft
claude plugin install structcraft@structcraft
```

Detalhes em [`integrations/claude-code`](../claude-code/README.md).
