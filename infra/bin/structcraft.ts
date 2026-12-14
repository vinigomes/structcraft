/**
 * App do CDK. Valores por contexto (`-c chave=valor` ou cdk.json):
 *   domainName, hostedZoneId  domínio próprio (structcraft.dev) e a zona dele no Route 53
 *   budgetEmail, monthlyBudgetUsd  alarme de orçamento
 *   githubClientId, githubAppSlug  liga o login com GitHub (segredos no Parameter Store)
 *   gitlabClientId  liga também o login com GitLab (segredo no Parameter Store)
 *   bitbucketClientId  liga também o login com Bitbucket (segredo no Parameter Store)
 */
import { App, Tags } from 'aws-cdk-lib';

import { DeployAccessStack } from '../lib/deploy-access-stack.js';
import { StructcraftOnlineStack } from '../lib/online-stack.js';

const app = new App();
const context = (name: string): string | undefined => {
  const value: unknown = app.node.tryGetContext(name);
  return typeof value === 'string' && value !== '' ? value : undefined;
};
const account = process.env['CDK_DEFAULT_ACCOUNT'];
const env = { region: 'us-east-1', ...(account ? { account } : {}) };

const domainName = context('domainName');
const hostedZoneId = context('hostedZoneId');
const budgetEmail = context('budgetEmail');
const budget = context('monthlyBudgetUsd');
const githubClientId = context('githubClientId');
const githubAppSlug = context('githubAppSlug');
const gitlabClientId = context('gitlabClientId');
const bitbucketClientId = context('bitbucketClientId');
const existingProviderArn = context('githubOidcProviderArn');

new StructcraftOnlineStack(app, 'StructcraftOnline', {
  env,
  description: 'structcraft online sob demanda (MCP, interface e análises)',
  ...(domainName ? { domainName } : {}),
  ...(hostedZoneId ? { hostedZoneId } : {}),
  ...(budgetEmail ? { budgetEmail } : {}),
  ...(budget ? { monthlyBudgetUsd: Number(budget) } : {}),
  ...(githubClientId ? { githubClientId } : {}),
  ...(githubAppSlug ? { githubAppSlug } : {}),
  ...(gitlabClientId ? { gitlabClientId } : {}),
  ...(bitbucketClientId ? { bitbucketClientId } : {}),
});

new DeployAccessStack(app, 'StructcraftDeployAccess', {
  env,
  description: 'Acesso de deploy do structcraft pelo GitHub Actions (OIDC)',
  repository: 'vinigomes/structcraft',
  environment: 'aws',
  // IDs públicos do dono e do repositório, para o `sub` do OIDC no formato com IDs.
  repositoryIds: { owner: '28329246', repository: '1475564137' },
  ...(existingProviderArn ? { existingProviderArn } : {}),
});

Tags.of(app).add('project', 'structcraft');
