import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import {
  OidcProviderNative,
  PolicyStatement,
  Role,
  WebIdentityPrincipal,
  type IOidcProvider,
} from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

export interface DeployAccessStackProps extends StackProps {
  /** Repositório que pode implantar, no formato dono/nome. */
  repository: string;
  /** Ambiente do GitHub Actions exigido no deploy (pode pedir aprovação manual). */
  environment: string;
  /** ARN de um provedor OIDC do GitHub que já exista na conta. Sem ele, um novo é criado. */
  existingProviderArn?: string;
}

/**
 * Acesso de deploy pelo GitHub Actions sem chave guardada: OIDC do GitHub + um papel que só
 * o repositório e o ambiente informados assumem, e que só assume os papéis do bootstrap do CDK.
 * Implantado uma vez, à mão, por quem administra a conta.
 */
export class DeployAccessStack extends Stack {
  constructor(scope: Construct, id: string, props: DeployAccessStackProps) {
    super(scope, id, props);
    const issuer = 'token.actions.githubusercontent.com';
    const provider: IOidcProvider = props.existingProviderArn
      ? OidcProviderNative.fromOidcProviderArn(this, 'GithubOidc', props.existingProviderArn)
      : new OidcProviderNative(this, 'GithubOidc', {
          url: `https://${issuer}`,
          clientIds: ['sts.amazonaws.com'],
        });

    const role = new Role(this, 'DeployRole', {
      roleName: 'structcraft-github-deploy',
      description: `Deploy do structcraft pelo GitHub Actions (${props.repository}, ambiente ${props.environment})`,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          [`${issuer}:aud`]: 'sts.amazonaws.com',
          [`${issuer}:sub`]: `repo:${props.repository}:environment:${props.environment}`,
        },
      }),
    });
    role.addToPolicy(
      new PolicyStatement({
        actions: ['sts:AssumeRole'],
        resources: [`arn:${this.partition}:iam::${this.account}:role/cdk-*`],
      }),
    );

    new CfnOutput(this, 'DeployRoleArn', { value: role.roleArn });
  }
}
