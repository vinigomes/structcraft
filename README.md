# StructCraft

Ferramenta de análise de estrutura e arquitetura de código: matriz de dependências, ciclos, levelização, regras de camadas, simulação de refatoração e gate de CI. Começa pelo ecossistema TypeScript (Node/Express e Angular).

> **Status:** alpha, marco M0 (fundação). Ainda não analisa código — veja o roadmap em [`SPEC.md`](SPEC.md) §10.

## Uso

```bash
npm install
npm run dev -- commands          # lista os comandos
npm run dev -- version --json    # saída JSON determinística
```

Depois do build (`npm run build`), os binários ficam em `dist/`:

```bash
node dist/cli/main.js commands
node dist/mcp/main.js            # servidor MCP via stdio
```

### Servidor MCP

Cada comando do registro vira uma tool `structcraft_<comando>`. Exemplo de configuração em um cliente MCP:

```json
{
  "mcpServers": {
    "structcraft": {
      "command": "node",
      "args": ["/caminho/para/structcraft/dist/mcp/main.js"]
    }
  }
}
```

## Desenvolvimento

```bash
npm run verify                   # lint + typecheck + testes
UPDATE_GOLDEN=1 npm test         # regenera golden files (revise o diff!)
```

Arquitetura, regras do projeto e fluxo de trabalho para agentes: [`AGENTS.md`](AGENTS.md).

### Adicionando um comando

1. Crie `core/commands/<nome>.ts` com `defineCommand({ name, summary, input, output, run, format })`.
2. Registre em `core/commands/index.ts`.
3. Pronto: ele aparece no CLI (`structcraft <nome>`), no MCP (`structcraft_<nome>`) e em `structcraft commands`.

## Clean-room

StructCraft é uma reimplementação independente, inspirada em conceitos publicados (DSM, levelização, componentes fortemente conexos). Não contém código, assets ou marcas de nenhum produto comercial e não tem afiliação com eles.

## Licença

Licenciado sob sua escolha de:

- MIT ([LICENSE-MIT](LICENSE-MIT))
- Apache License 2.0 ([LICENSE-APACHE](LICENSE-APACHE))

Salvo declaração explícita em contrário, qualquer contribuição enviada para inclusão neste projeto, conforme definido na licença Apache-2.0, será licenciada nos termos acima, sem termos ou condições adicionais.
