# Plugin do StructCraft para o Claude Code (diretório)

Versão do plugin publicada no diretório de plugins do Claude. Traz a skill e o comando do StructCraft, que analisa a estrutura e a arquitetura de projetos TypeScript/JavaScript.

O que vem no plugin:

- **Skill `structcraft`**: o Claude usa as tools do StructCraft quando você pergunta sobre dependências, ciclos, camadas ou impacto de uma refatoração.
- **Comando `/structcraft:revisar-arquitetura [pasta]`**: revisão completa com prioridades e simulação das correções.

## As tools

As tools `structcraft_*` vêm do plugin StructCraft completo, publicado no marketplace do próprio repositório do StructCraft. Ele roda a análise na sua máquina, inclusive em repositórios privados, e nada do código sai dela. Sem ele, a skill avisa que ele é necessário em vez de tentar analisar o código.

O plugin completo já traz esta mesma skill e este mesmo comando, então com ele instalado este pode ser removido.
