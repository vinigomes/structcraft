# Infra do structcraft online (AWS, CDK)

Fase 0 do plano do structcraft online: o mesmo serviço de hoje (repositórios públicos do GitHub,
interface e MCP em `/mcp`), sob demanda na AWS em `us-east-1`. Nada fica ligado esperando.

```
structcraft.dev ─▶ API Gateway (HTTP API, 20 pedidos/s) ─▶ Lambda web ──invoca sem esperar──▶ Lambda de análise
                                                             │  lê                               │ grava
                                                             ▼                                   ▼
                                                   S3 (resultados, KMS) ◀───────────────────────┘
                                                   DynamoDB (travas com TTL)
```

- **Lambda web** (`runtime/web.ts`): o `structcraft serve` de sempre, atrás do AWS Lambda Web
  Adapter. Só lê resultados. Se a análise não termina em 25 s, a tool do MCP responde
  "em andamento" e a próxima chamada encontra o resultado guardado.
- **Lambda de análise** (`runtime/worker.ts`): clona em `/tmp`, varre, grava o resultado (sem
  código-fonte) no S3, apaga o clone e solta a trava. Até 15 min, 3008 MB (o teto de contas novas), sem novas tentativas.
- **S3** cifrado com a chave KMS do projeto: `public/` vence em 7 dias (a web considera vencido
  em 30 min), `errors/` em 1 dia. Sem acesso público, só HTTPS.
- **DynamoDB** por pedido: uma trava por repositório, para duas Lambdas web não dispararem a
  mesma análise. Some sozinha pelo TTL se a análise morrer.
- **Painel** `structcraft` no CloudWatch (análises por dia, duração, pedidos, erros), logs por 30
  dias e alarme de orçamento por e-mail (80% do gasto real, 100% da previsão).
- Sem VPC e sem NAT.

As tabelas de contas, tokens e consentimentos, o SES e o login entram na fase 1.

## Comandos

```bash
npm ci            # na raiz e em infra/
npm run verify    # lint, tipos e testes (sem conta AWS)
npx cdk synth     # gera o CloudFormation em cdk.out/ (sem conta AWS)
```

## Primeiro deploy (uma vez, por quem administra a conta)

Nada disso roda sozinho: o merge na main não implanta nada.

1. Credenciais de administrador da conta no terminal, região `us-east-1`.
2. `npx cdk bootstrap aws://<conta>/us-east-1`
3. `npx cdk deploy StructcraftDeployAccess` cria o acesso do GitHub Actions por OIDC (sem chave
   guardada). Se a conta já tem o provedor OIDC do GitHub, passe
   `-c githubOidcProviderArn=<arn>`. A saída `DeployRoleArn` é o papel do deploy.
4. No GitHub, em Settings → Environments, crie o ambiente `aws` (vale exigir aprovação) e as
   variáveis do repositório:
   - `AWS_DEPLOY_ROLE_ARN`: a saída do passo 3
   - `STRUCTCRAFT_DOMAIN`: `structcraft.dev`
   - `AWS_HOSTED_ZONE_ID`: o id da zona de structcraft.dev no Route 53
   - `AWS_BUDGET_EMAIL`: quem recebe o alarme de orçamento
5. Actions → **Infra AWS** → Run workflow. O deploy constrói a imagem, publica no ECR do
   bootstrap e cria a stack `StructcraftOnline`. A saída `Url` é o endereço do serviço.

Para testar sem o domínio, deixe `STRUCTCRAFT_DOMAIN` vazio: o serviço fica no endereço padrão
do API Gateway. Com o domínio, só `https://structcraft.dev` responde, porque o resource do MCP
precisa bater com a URL.

## Login com GitHub (opcional)

Sem estes passos o serviço segue anônimo, só com repositórios públicos.

1. Crie um GitHub App com o callback `https://structcraft.dev/auth/callback/github`, permissão
   de leitura em Contents e Metadata, e "Expire user authorization tokens" ligado.
2. Guarde os dois segredos no Parameter Store, como SecureString, na `us-east-1`:
   - `/structcraft/github-client-secret`: o client secret do app
   - `/structcraft/auth-key`: 32 bytes aleatórios em base64 (`openssl rand -base64 32`)
3. Variáveis do repositório: `STRUCTCRAFT_GITHUB_CLIENT_ID` (client id do app) e
   `STRUCTCRAFT_GITHUB_APP_SLUG` (o nome curto, para o link de instalação). O login exige o
   domínio próprio.
4. Run workflow de novo.

Para entrar também com o GitLab (gitlab.com), crie um aplicativo OAuth em
User Settings → Applications, confidencial, com o callback
`https://structcraft.dev/auth/callback/gitlab` e os escopos `read_user`, `read_api` e
`read_repository`. Guarde o secret em `/structcraft/gitlab-client-secret` (SecureString) e
defina a variável `STRUCTCRAFT_GITLAB_CLIENT_ID` com o Application ID. O GitLab só liga junto
com o login do GitHub.

Para entrar também com o Bitbucket (bitbucket.org), crie um OAuth consumer em
Workspace settings → OAuth consumers, com o callback
`https://structcraft.dev/auth/callback/bitbucket`, "This is a private consumer" ligado e as
permissões Account: Read e Repositories: Read. Guarde o secret em
`/structcraft/bitbucket-client-secret` (SecureString) e defina a variável
`STRUCTCRAFT_BITBUCKET_CLIENT_ID` com a key do consumer. O Bitbucket também só liga junto com o
login do GitHub.

As contas ficam na tabela `AccountsTable` (saída da stack), cifrada com a chave do serviço,
retida se a stack for apagada e com recuperação para um ponto no tempo. Nela só há hashes dos
tokens emitidos e o token do GitHub cifrado; nenhum segredo vai para a configuração da Lambda.
Se um parâmetro faltar, a Lambda sobe sem login e registra o motivo no log. Trocar a
`auth-key` desconecta todo mundo.

Para um repositório privado, a Lambda web cifra o token do GitHub, do GitLab ou do Bitbucket com a chave do serviço,
amarrado à conta e ao repositório do pedido, e só então chama a Lambda de análise. Ela abre o
token, clona e grava o resultado em `accounts/<conta>/` no bucket (falhas em
`errors/accounts/<conta>/`), separado dos resultados públicos. O token aberto nunca vai para o
evento, o log ou o bucket.

## Custo

Parado, perto de US$ 3,50 por mês (zona do Route 53, chave KMS e o domínio). Cada análise de
3 min com 3008 MB usa perto de 530 GB-s; a cota gratuita da Lambda cobre perto de 750 por mês. O limite do
orçamento padrão é US$ 20 (`-c monthlyBudgetUsd=<valor>`).

As Lambdas são x86_64 para a imagem ser construída nos runners comuns do GitHub. ARM deve sair
mais barato e fica para quando houver métricas de uso.
