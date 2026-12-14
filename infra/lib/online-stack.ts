import { CfnOutput, Duration, RemovalPolicy, Size, Stack, type StackProps } from 'aws-cdk-lib';
import { DomainName, HttpApi, HttpStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { CfnBudget } from 'aws-cdk-lib/aws-budgets';
import { Certificate, CertificateValidation } from 'aws-cdk-lib/aws-certificatemanager';
import { Dashboard, GraphWidget, Metric, Stats } from 'aws-cdk-lib/aws-cloudwatch';
import { AttributeType, BillingMode, Table, TableEncryption } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Key } from 'aws-cdk-lib/aws-kms';
import { Architecture, DockerImageCode, DockerImageFunction } from 'aws-cdk-lib/aws-lambda';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { AaaaRecord, ARecord, HostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { ApiGatewayv2DomainProperties } from 'aws-cdk-lib/aws-route53-targets';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { fileURLToPath } from 'node:url';

export interface OnlineStackProps extends StackProps {
  /** Domínio público (ex.: structcraft.dev). Sem ele, o serviço fica no endereço padrão do API Gateway. */
  domainName?: string;
  /** Zona do Route 53 do domínio (criada junto com o registro). Obrigatória com `domainName`. */
  hostedZoneId?: string;
  /** E-mail que recebe o alarme de orçamento. Sem ele, o alarme não é criado. */
  budgetEmail?: string;
  /** Limite mensal do orçamento, em dólares. */
  monthlyBudgetUsd?: number;
  /**
   * Client id do GitHub App. Com ele, o login com GitHub liga; os segredos ficam no Parameter
   * Store (SecureString) em `<secretsPrefix>github-client-secret` e `<secretsPrefix>auth-key`.
   */
  githubClientId?: string;
  /** Nome curto do GitHub App, para o link de instalação. */
  githubAppSlug?: string;
  /**
   * Application ID do aplicativo OAuth no gitlab.com. Com ele (e o login com GitHub ligado), o
   * login com GitLab também liga; o segredo fica em `<secretsPrefix>gitlab-client-secret`.
   */
  gitlabClientId?: string;
  /**
   * Key do consumidor OAuth no Bitbucket Cloud. Com ela (e o login com GitHub ligado), o login com
   * Bitbucket também liga; o secret fica em `<secretsPrefix>bitbucket-client-secret`.
   */
  bitbucketClientId?: string;
  /** Prefixo dos parâmetros de segredo no Parameter Store. Padrão: /structcraft/. */
  secretsPrefix?: string;
  /**
   * Imagem das duas Lambdas. Padrão: infra/Dockerfile construído a partir da raiz do repositório.
   * Os testes trocam por uma imagem pronta para não copiar o repositório.
   */
  image?: (cmd: string[]) => DockerImageCode;
}

/** Memória do worker: o teto da Lambda em contas novas (contas antigas aceitam até 10240). */
export const WORKER_MEMORY_MB = 3008;

/** Raiz do repositório (contexto do `docker build`), a partir de infra/lib. */
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const defaultImage = (cmd: string[]) =>
  DockerImageCode.fromImageAsset(REPO_ROOT, {
    file: 'infra/Dockerfile',
    cmd,
    exclude: [
      'infra/cdk.out',
      'infra/node_modules',
      '**/node_modules',
      'dist',
      '.git',
      'vscode',
      'app/src-tauri',
    ],
  });

/** Tempo máximo do API Gateway é 30 s; a Lambda web para um pouco antes. */
const WEB_TIMEOUT = Duration.seconds(29);
/** Teto da Lambda; o job tem os próprios limites de clone e tamanho. */
const WORKER_TIMEOUT = Duration.minutes(15);

/**
 * structcraft online sob demanda na AWS (fase 0 do plano): nada fica ligado esperando.
 *
 * - API Gateway HTTP API (com structcraft.dev, se informado) → Lambda web (`structcraft serve`
 *   pelo Lambda Web Adapter).
 * - Lambda de análise disparada sem espera: clona em /tmp, grava o resultado no S3 e termina.
 * - S3 cifrado com KMS guarda só o resultado derivado; DynamoDB sob demanda guarda as travas
 *   e, numa tabela própria, as contas e os tokens do login (só hashes e tokens cifrados).
 * - Sem VPC e sem NAT. Logs com prazo, painel de uso e alarme de orçamento.
 */
export class StructcraftOnlineStack extends Stack {
  readonly api: HttpApi;
  readonly web: DockerImageFunction;
  readonly worker: DockerImageFunction;
  readonly results: Bucket;
  readonly locks: Table;
  readonly accounts: Table;

  constructor(scope: Construct, id: string, props: OnlineStackProps = {}) {
    super(scope, id, props);
    if (props.domainName && !props.hostedZoneId)
      throw new Error('hostedZoneId é obrigatório junto com domainName');
    const image = props.image ?? defaultImage;

    const key = new Key(this, 'Key', {
      alias: 'alias/structcraft',
      description: 'Cifra os resultados e as travas do structcraft online',
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    this.results = new Bucket(this, 'Results', {
      encryption: BucketEncryption.KMS,
      encryptionKey: key,
      bucketKeyEnabled: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        // Resultados de repositórios públicos: a Lambda web considera vencidos em 30 min.
        { id: 'resultados-publicos', prefix: 'public/', expiration: Duration.days(7) },
        { id: 'falhas', prefix: 'errors/', expiration: Duration.days(1) },
        { id: 'uploads-incompletos', abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
    });

    this.locks = new Table(this, 'Locks', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      encryption: TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: key,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Contas do login: retidas se a stack for apagada, com recuperação para um ponto no tempo.
    this.accounts = new Table(this, 'Accounts', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      encryption: TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: key,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const adapter = { AWS_LWA_PORT: '8080', AWS_LWA_READINESS_CHECK_PATH: '/health', PORT: '8080' };
    const storage = {
      STRUCTCRAFT_RESULTS_BUCKET: this.results.bucketName,
      STRUCTCRAFT_LOCKS_TABLE: this.locks.tableName,
      // cifra o token do GitHub no caminho entre as Lambdas
      STRUCTCRAFT_KEY_ID: key.keyArn,
    };

    this.worker = new DockerImageFunction(this, 'Worker', {
      description: 'structcraft: analisa um repositório e grava o resultado',
      // 3008 MB é o teto de memória da Lambda em contas novas; a heap do Node fica abaixo dele.
      code: image(['node', '--max-old-space-size=2560', 'dist/cli/worker.mjs']),
      architecture: Architecture.X86_64,
      memorySize: WORKER_MEMORY_MB,
      ephemeralStorageSize: Size.gibibytes(2),
      timeout: WORKER_TIMEOUT,
      retryAttempts: 0,
      maxEventAge: Duration.minutes(15),
      logGroup: new LogGroup(this, 'WorkerLogs', {
        retention: RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      environment: { ...adapter, ...storage, AWS_LWA_PASS_THROUGH_PATH: '/events', NODE_ENV: 'production' },
    });
    this.results.grantPut(this.worker, 'public/*');
    this.results.grantPut(this.worker, 'errors/*');
    this.results.grantPut(this.worker, 'accounts/*');
    this.locks.grant(this.worker, 'dynamodb:DeleteItem');
    key.grantEncryptDecrypt(this.worker);

    const publicUrl = props.domainName ? `https://${props.domainName}` : '';
    const secretsPrefix = props.secretsPrefix ?? '/structcraft/';
    if (!secretsPrefix.startsWith('/') || !secretsPrefix.endsWith('/'))
      throw new Error('secretsPrefix precisa começar e terminar com /');
    if (props.githubClientId && !props.domainName)
      throw new Error('O login com GitHub precisa do domínio próprio (domainName)');
    this.web = new DockerImageFunction(this, 'Web', {
      description: 'structcraft: MCP, interface e páginas',
      code: image(['node', '--max-old-space-size=768', 'dist/cli/web.mjs']),
      architecture: Architecture.X86_64,
      memorySize: 1024,
      timeout: WEB_TIMEOUT,
      logGroup: new LogGroup(this, 'WebLogs', {
        retention: RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      environment: {
        ...adapter,
        ...storage,
        NODE_ENV: 'production',
        STRUCTCRAFT_WORKER_FUNCTION: this.worker.functionName,
        STRUCTCRAFT_TOOL_WAIT_MS: '25000',
        STRUCTCRAFT_AUTH_TABLE: this.accounts.tableName,
        ...(publicUrl ? { STRUCTCRAFT_PUBLIC_URL: publicUrl } : {}),
        ...(props.githubClientId
          ? {
              STRUCTCRAFT_GITHUB_CLIENT_ID: props.githubClientId,
              STRUCTCRAFT_SECRETS_PREFIX: secretsPrefix,
              ...(props.githubAppSlug ? { STRUCTCRAFT_GITHUB_APP_SLUG: props.githubAppSlug } : {}),
              ...(props.gitlabClientId ? { STRUCTCRAFT_GITLAB_CLIENT_ID: props.gitlabClientId } : {}),
              ...(props.bitbucketClientId
                ? { STRUCTCRAFT_BITBUCKET_CLIENT_ID: props.bitbucketClientId }
                : {}),
            }
          : {}),
      },
    });
    this.results.grantRead(this.web, 'public/*');
    this.results.grantRead(this.web, 'errors/*');
    this.results.grantRead(this.web, 'accounts/*');
    this.locks.grant(this.web, 'dynamodb:PutItem', 'dynamodb:DeleteItem');
    key.grantEncryptDecrypt(this.web);
    this.worker.grantInvoke(this.web);
    this.accounts.grant(this.web, 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:DeleteItem');
    if (props.githubClientId) {
      // Só os parâmetros do login; a chave aws/ssm padrão decifra pelo próprio serviço.
      const names = [
        'github-client-secret',
        'auth-key',
        ...(props.gitlabClientId ? ['gitlab-client-secret'] : []),
        ...(props.bitbucketClientId ? ['bitbucket-client-secret'] : []),
      ];
      this.web.addToRolePolicy(
        new PolicyStatement({
          actions: ['ssm:GetParameters'],
          resources: names.map(
            (name) =>
              `arn:${this.partition}:ssm:${this.region}:${this.account}:parameter${secretsPrefix}${name}`,
          ),
        }),
      );
    }

    let domain: DomainName | undefined;
    if (props.domainName && props.hostedZoneId) {
      const zone = HostedZone.fromHostedZoneAttributes(this, 'Zone', {
        hostedZoneId: props.hostedZoneId,
        zoneName: props.domainName,
      });
      const certificate = new Certificate(this, 'Certificate', {
        domainName: props.domainName,
        validation: CertificateValidation.fromDns(zone),
      });
      domain = new DomainName(this, 'Domain', { domainName: props.domainName, certificate });
      const target = RecordTarget.fromAlias(
        new ApiGatewayv2DomainProperties(domain.regionalDomainName, domain.regionalHostedZoneId),
      );
      new ARecord(this, 'AliasA', { zone, target });
      new AaaaRecord(this, 'AliasAAAA', { zone, target });
    }

    this.api = new HttpApi(this, 'Api', {
      description: 'structcraft online',
      defaultIntegration: new HttpLambdaIntegration('WebIntegration', this.web),
      createDefaultStage: false,
      // Com domínio próprio, só ele responde: o resource do MCP precisa bater com a URL.
      disableExecuteApiEndpoint: domain !== undefined,
    });
    new HttpStage(this, 'Stage', {
      httpApi: this.api,
      stageName: '$default',
      autoDeploy: true,
      // Freio de custo e de abuso, acima do limite por IP que o serviço já aplica.
      throttle: { rateLimit: 20, burstLimit: 40 },
      ...(domain ? { domainMapping: { domainName: domain } } : {}),
    });

    if (props.budgetEmail) {
      const subscribers = [{ subscriptionType: 'EMAIL', address: props.budgetEmail }];
      new CfnBudget(this, 'Budget', {
        budget: {
          budgetName: 'structcraft-mensal',
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: props.monthlyBudgetUsd ?? 20, unit: 'USD' },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              notificationType: 'ACTUAL',
              comparisonOperator: 'GREATER_THAN',
              threshold: 80,
              thresholdType: 'PERCENTAGE',
            },
            subscribers,
          },
          {
            notification: {
              notificationType: 'FORECASTED',
              comparisonOperator: 'GREATER_THAN',
              threshold: 100,
              thresholdType: 'PERCENTAGE',
            },
            subscribers,
          },
        ],
      });
    }

    const usage = (name: string, statistic: string = Stats.SUM) =>
      new Metric({ namespace: 'StructCraft', metricName: name, statistic, period: Duration.days(1) });
    const daily = { period: Duration.days(1) };
    new Dashboard(this, 'Dashboard', {
      dashboardName: 'structcraft',
      widgets: [
        [
          new GraphWidget({
            title: 'Análises por dia',
            left: [usage('Analyses'), usage('AnalysisFailures')],
            width: 12,
          }),
          new GraphWidget({
            title: 'Duração da análise (s)',
            left: [usage('AnalysisSeconds', Stats.AVERAGE), usage('AnalysisSeconds', Stats.p(90))],
            width: 12,
          }),
        ],
        [
          new GraphWidget({
            title: 'Pedidos por dia',
            left: [this.api.metricCount(daily), this.api.metricServerError(daily)],
            width: 12,
          }),
          new GraphWidget({
            title: 'Lambdas: invocações e erros por dia',
            left: [
              this.web.metricInvocations(daily),
              this.web.metricErrors(daily),
              this.worker.metricInvocations(daily),
              this.worker.metricErrors(daily),
            ],
            width: 12,
          }),
        ],
      ],
    });

    new CfnOutput(this, 'Url', { value: publicUrl || this.api.apiEndpoint });
    new CfnOutput(this, 'ResultsBucket', { value: this.results.bucketName });
    new CfnOutput(this, 'AccountsTable', { value: this.accounts.tableName });
  }
}
