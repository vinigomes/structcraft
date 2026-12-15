# Marca do StructCraft

Os estratos (níveis) e o bloco vermelho (um ciclo), no mesmo visual do ícone da extensão e do app.

| Arquivo                      | Uso                                                |
| ---------------------------- | -------------------------------------------------- |
| `logo.svg`                   | Logo completo, fonte vetorial (512×512).           |
| `github-app-logo.png`        | Logo do GitHub App (1024×1024, fundo claro).       |
| `github-app-logo-escuro.png` | Mesma coisa com fundo escuro.                      |
| `favicon.svg`                | Favicon simplificado (4 faixas), legível em 16 px. |
| `favicon.ico`                | Favicon com 16, 32 e 48 px.                        |
| `apple-touch-icon.png`       | Ícone de atalho no iPhone/iPad (180×180).          |

O site online serve os três últimos em `/favicon.svg`, `/favicon.ico` e `/apple-touch-icon.png`.
Eles vão embutidos em `core/site/favicon.ts`; depois de trocar algum deles, rode
`node scripts/build-favicon.mjs` (o teste `tests/core/icons.test.ts` avisa se esquecer).
