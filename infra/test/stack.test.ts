import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { DockerImageCode } from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';

import { DeployAccessStack } from '../lib/deploy-access-stack.js';
import { StructcraftOnlineStack, type OnlineStackProps } from '../lib/online-stack.js';

const env = { account: '111111111111', region: 'us-east-1' };

function synth(props: Omit<OnlineStackProps, 'image'> = {}): Template {
  const app = new App();
  // Imagem pronta: os testes não copiam o repositório nem chamam o docker.
  const repo = Repository.fromRepositoryName(new Stack(app, 'Images', { env }), 'Repo', 'structcraft');
  const stack = new StructcraftOnlineStack(app, 'Test', {
    env,
    ...props,
    image: (cmd) => DockerImageCode.fromEcr(repo, { cmd }),
  });
  return Template.fromStack(stack);
}

describe('StructcraftOnlineStack', () => {
  it('tem só recursos sob demanda: duas Lambdas, HTTP API, S3, DynamoDB por pedido e nada de VPC', () => {
    const t = synth();
    t.resourceCountIs('AWS::Lambda::Function', 2);
    t.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    t.resourceCountIs('AWS::EC2::VPC', 0);
    t.resourceCountIs('AWS::EC2::NatGateway', 0);
    t.hasResourceProperties('AWS::DynamoDB::Table', {
      BillingMode: 'PAY_PER_REQUEST',
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
      SSESpecification: Match.objectLike({ SSEEnabled: true, SSEType: 'KMS' }),
    });
    for (const fn of Object.values(t.findResources('AWS::Lambda::Function'))) {
      expect((fn as { Properties: Record<string, unknown> }).Properties['VpcConfig']).toBeUndefined();
    }
  });

  it('guarda os resultados cifrados com KMS, sem acesso público e com prazos de ciclo de vida', () => {
    const t = synth();
    t.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });
    t.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          Match.objectLike({
            BucketKeyEnabled: true,
            ServerSideEncryptionByDefault: Match.objectLike({ SSEAlgorithm: 'aws:kms' }),
          }),
        ],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({ Prefix: 'public/', ExpirationInDays: 7 }),
          Match.objectLike({ Prefix: 'errors/', ExpirationInDays: 1 }),
        ]),
      },
    });
    // só HTTPS
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
        ]),
      },
    });
  });

  it('a Lambda de análise vai até 15 min, sem novas tentativas, cabe no teto de memória de contas novas e recebe os eventos pelo adaptador', () => {
    const t = synth();
    t.hasResourceProperties('AWS::Lambda::Function', {
      Timeout: 900,
      MemorySize: 3008,
      EphemeralStorage: { Size: 2048 },
      ImageConfig: { Command: ['node', '--max-old-space-size=2560', 'dist/cli/worker.mjs'] },
      Environment: {
        Variables: Match.objectLike({ AWS_LWA_PASS_THROUGH_PATH: '/events', AWS_LWA_PORT: '8080' }),
      },
    });
    t.hasResourceProperties('AWS::Lambda::EventInvokeConfig', { MaximumRetryAttempts: 0 });
  });

  it('a Lambda web para antes do limite de 30 s do API Gateway e responde "em andamento" antes disso', () => {
    const t = synth();
    t.hasResourceProperties('AWS::Lambda::Function', {
      Timeout: 29,
      ImageConfig: { Command: Match.arrayWith(['dist/cli/web.mjs']) },
      Environment: { Variables: Match.objectLike({ STRUCTCRAFT_TOOL_WAIT_MS: '25000' }) },
    });
  });

  it('a Lambda web só lê resultados; quem grava é a Lambda de análise', () => {
    const t = synth();
    const policies = Object.values(t.findResources('AWS::IAM::Policy')).map((p) =>
      JSON.stringify((p as { Properties: unknown }).Properties),
    );
    const web = policies.find((p) => p.includes('WebServiceRole'));
    const worker = policies.find((p) => p.includes('WorkerServiceRole'));
    expect(web).toBeDefined();
    expect(worker).toBeDefined();
    expect(web).not.toContain('s3:PutObject');
    expect(web).toContain('lambda:InvokeFunction');
    expect(worker).toContain('s3:PutObject');
    expect(worker).not.toContain('lambda:InvokeFunction');
    expect(worker).not.toContain('dynamodb:PutItem');
    // resultados de conta: a análise grava, a web lê
    expect(worker).toContain('/accounts/*');
    expect(web).toContain('/accounts/*');
  });

  it('as duas Lambdas recebem a chave que cifra o token do GitHub entre elas', () => {
    const t = synth();
    for (const cmd of ['dist/cli/web.mjs', 'dist/cli/worker.mjs']) {
      t.hasResourceProperties('AWS::Lambda::Function', {
        ImageConfig: { Command: Match.arrayWith([cmd]) },
        Environment: { Variables: Match.objectLike({ STRUCTCRAFT_KEY_ID: Match.anyValue() }) },
      });
    }
  });

  it('contas do login numa tabela própria, retida, com recuperação e cifrada', () => {
    const t = synth();
    t.resourceCountIs('AWS::DynamoDB::Table', 2);
    t.hasResource('AWS::DynamoDB::Table', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
        TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
        SSESpecification: Match.objectLike({ SSEEnabled: true, SSEType: 'KMS' }),
      }),
    });
    const policies = Object.values(t.findResources('AWS::IAM::Policy')).map((p) =>
      JSON.stringify((p as { Properties: unknown }).Properties),
    );
    const web = policies.find((p) => p.includes('WebServiceRole')) ?? '';
    expect(web).toContain('dynamodb:GetItem');
    // sem login configurado, nada de Parameter Store
    expect(web).not.toContain('ssm:GetParameters');
  });

  it('com o GitHub App, liga o login e lê só os dois segredos do Parameter Store', () => {
    const t = synth({
      domainName: 'structcraft.dev',
      hostedZoneId: 'Z123',
      githubClientId: 'Iv1.teste',
      githubAppSlug: 'structcraft',
    });
    t.hasResourceProperties('AWS::Lambda::Function', {
      ImageConfig: { Command: Match.arrayWith(['dist/cli/web.mjs']) },
      Environment: {
        Variables: Match.objectLike({
          STRUCTCRAFT_GITHUB_CLIENT_ID: 'Iv1.teste',
          STRUCTCRAFT_GITHUB_APP_SLUG: 'structcraft',
          STRUCTCRAFT_SECRETS_PREFIX: '/structcraft/',
        }),
      },
    });
    const web =
      Object.values(t.findResources('AWS::IAM::Policy'))
        .map((p) => JSON.stringify((p as { Properties: unknown }).Properties))
        .find((p) => p.includes('WebServiceRole')) ?? '';
    expect(web).toContain('ssm:GetParameters');
    expect(web).toContain(':parameter/structcraft/github-client-secret');
    expect(web).toContain(':parameter/structcraft/auth-key');
    expect(web).not.toContain('gitlab-client-secret');
    expect(web).not.toContain('bitbucket-client-secret');
    // os segredos nunca vão para a configuração da Lambda
    const fns = JSON.stringify(t.findResources('AWS::Lambda::Function'));
    expect(fns).not.toContain('STRUCTCRAFT_GITHUB_CLIENT_SECRET');
    expect(fns).not.toContain('STRUCTCRAFT_AUTH_KEY');
  });

  it('com o aplicativo do GitLab, passa o id e libera só mais o segredo dele', () => {
    const t = synth({
      domainName: 'structcraft.dev',
      hostedZoneId: 'Z123',
      githubClientId: 'Iv1.teste',
      gitlabClientId: 'gl-teste',
    });
    t.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ STRUCTCRAFT_GITLAB_CLIENT_ID: 'gl-teste' }) },
    });
    const web =
      Object.values(t.findResources('AWS::IAM::Policy'))
        .map((p) => JSON.stringify((p as { Properties: unknown }).Properties))
        .find((p) => p.includes('WebServiceRole')) ?? '';
    expect(web).toContain(':parameter/structcraft/gitlab-client-secret');
    expect(JSON.stringify(t.findResources('AWS::Lambda::Function'))).not.toContain(
      'STRUCTCRAFT_GITLAB_CLIENT_SECRET',
    );
  });

  it('com o consumidor do Bitbucket, passa a key e libera só mais o secret dele', () => {
    const t = synth({
      domainName: 'structcraft.dev',
      hostedZoneId: 'Z123',
      githubClientId: 'Iv1.teste',
      bitbucketClientId: 'bb-teste',
    });
    t.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ STRUCTCRAFT_BITBUCKET_CLIENT_ID: 'bb-teste' }) },
    });
    const web =
      Object.values(t.findResources('AWS::IAM::Policy'))
        .map((p) => JSON.stringify((p as { Properties: unknown }).Properties))
        .find((p) => p.includes('WebServiceRole')) ?? '';
    expect(web).toContain(':parameter/structcraft/bitbucket-client-secret');
    expect(web).not.toContain('gitlab-client-secret');
    expect(JSON.stringify(t.findResources('AWS::Lambda::Function'))).not.toContain(
      'STRUCTCRAFT_BITBUCKET_CLIENT_SECRET',
    );
  });

  it('login sem domínio próprio ou com prefixo inválido não sintetiza', () => {
    expect(() => synth({ githubClientId: 'Iv1.teste' })).toThrow('domínio');
    expect(() =>
      synth({
        domainName: 'structcraft.dev',
        hostedZoneId: 'Z',
        githubClientId: 'x',
        secretsPrefix: 'sem-barra',
      }),
    ).toThrow('secretsPrefix');
  });

  it('limita pedidos no API Gateway', () => {
    synth().hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      AutoDeploy: true,
      DefaultRouteSettings: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
    });
  });

  it('sem domínio, não cria certificado nem registros DNS', () => {
    const t = synth();
    t.resourceCountIs('AWS::CertificateManager::Certificate', 0);
    t.resourceCountIs('AWS::Route53::RecordSet', 0);
    t.resourceCountIs('AWS::Budgets::Budget', 0);
  });

  it('com structcraft.dev, cria certificado, registros e a URL pública, e fecha o endereço padrão', () => {
    const t = synth({ domainName: 'structcraft.dev', hostedZoneId: 'Z123' });
    t.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'structcraft.dev',
      ValidationMethod: 'DNS',
    });
    t.resourceCountIs('AWS::Route53::RecordSet', 2);
    t.hasResourceProperties('AWS::ApiGatewayV2::Api', { DisableExecuteApiEndpoint: true });
    t.hasResourceProperties('AWS::ApiGatewayV2::ApiMapping', { Stage: '$default' });
    t.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ STRUCTCRAFT_PUBLIC_URL: 'https://structcraft.dev' }) },
    });
  });

  it('domínio sem zona é erro', () => {
    expect(() => synth({ domainName: 'structcraft.dev' })).toThrow(/hostedZoneId/);
  });

  it('cria o alarme de orçamento quando há e-mail', () => {
    synth({ budgetEmail: 'alguem@example.com', monthlyBudgetUsd: 15 }).hasResourceProperties(
      'AWS::Budgets::Budget',
      {
        Budget: Match.objectLike({ BudgetLimit: { Amount: 15, Unit: 'USD' }, TimeUnit: 'MONTHLY' }),
      },
    );
  });

  it('guarda logs por 30 dias e tem painel de uso', () => {
    const t = synth();
    t.allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 30 });
    t.hasResourceProperties('AWS::CloudWatch::Dashboard', { DashboardName: 'structcraft' });
  });
});

describe('DeployAccessStack', () => {
  it('só o repositório e o ambiente informados assumem o papel, que só assume os papéis do CDK', () => {
    const app = new App();
    const t = Template.fromStack(
      new DeployAccessStack(app, 'Access', { env, repository: 'vinigomes/structcraft', environment: 'aws' }),
    );
    t.hasResourceProperties('AWS::IAM::OIDCProvider', {
      Url: 'https://token.actions.githubusercontent.com',
      ClientIdList: ['sts.amazonaws.com'],
    });
    t.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Action: 'sts:AssumeRoleWithWebIdentity',
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                'token.actions.githubusercontent.com:sub': 'repo:vinigomes/structcraft:environment:aws',
              },
            },
          }),
        ],
      },
    });
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: [
          Match.objectLike({
            Action: 'sts:AssumeRole',
            Resource: { 'Fn::Join': ['', Match.arrayWith([':iam::111111111111:role/cdk-*'])] },
          }),
        ],
      },
    });
  });

  it('reusa um provedor OIDC que já exista', () => {
    const app = new App();
    const t = Template.fromStack(
      new DeployAccessStack(app, 'Access', {
        env,
        repository: 'vinigomes/structcraft',
        environment: 'aws',
        existingProviderArn: 'arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com',
      }),
    );
    t.resourceCountIs('AWS::IAM::OIDCProvider', 0);
  });

  it('com os IDs, aceita também o sub no formato com IDs do GitHub', () => {
    const app = new App();
    const t = Template.fromStack(
      new DeployAccessStack(app, 'Access', {
        env,
        repository: 'vinigomes/structcraft',
        environment: 'aws',
        repositoryIds: { owner: '28329246', repository: '1475564137' },
      }),
    );
    t.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                'token.actions.githubusercontent.com:sub': [
                  'repo:vinigomes/structcraft:environment:aws',
                  'repo:vinigomes@28329246/structcraft@1475564137:environment:aws',
                ],
              },
            },
          }),
        ],
      },
    });
  });
});
