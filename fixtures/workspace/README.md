Workspace com dois repos. `web` importa o pacote interno `@acme/core`, que é o repo `core` do mesmo workspace,
e um pacote de terceiros (`lodash`, não instalado). Esperado: aresta cross-repo web → core:src/index.ts.
