import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { DecryptCommand, EncryptCommand, KMSClient } from '@aws-sdk/client-kms';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';

import type { KeyValueStore } from '../../mcp/auth/kv.js';
import type { BlobStore, InvokeWorker, LockTable, TokenCipher } from './ports.js';

/** Objetos no S3. A cifra (KMS) vem da configuração padrão do bucket. */
export function s3BlobStore(bucket: string, client = new S3Client({})): BlobStore {
  return {
    async get(key) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return out.Body ? await out.Body.transformToString('utf8') : undefined;
      } catch (error) {
        if (error instanceof NoSuchKey) return undefined;
        throw error;
      }
    },
    async put(key, body) {
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/json' }),
      );
    },
  };
}

/** Trava no DynamoDB: grava só se não existe ou se o prazo da anterior já passou. */
export function dynamoLockTable(table: string, client = new DynamoDBClient({})): LockTable {
  return {
    async acquire(id, ttlSeconds) {
      const now = Math.floor(Date.now() / 1000);
      try {
        await client.send(
          new PutItemCommand({
            TableName: table,
            Item: { pk: { S: id }, expiresAt: { N: String(now + ttlSeconds) } },
            ConditionExpression: 'attribute_not_exists(pk) OR expiresAt < :now',
            ExpressionAttributeValues: { ':now': { N: String(now) } },
          }),
        );
        return true;
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) return false;
        throw error;
      }
    },
    async release(id) {
      await client.send(new DeleteItemCommand({ TableName: table, Key: { pk: { S: id } } }));
    },
  };
}

/**
 * Contas, clientes e tokens do login numa tabela do DynamoDB (`pk` → `v`).
 *
 * O prazo fica em dois atributos: `exp` em milissegundos, conferido em toda leitura, e
 * `expiresAt` em segundos, que o TTL do DynamoDB usa para apagar (com atraso de até dois dias,
 * por isso a conferência na leitura).
 */
export function dynamoKeyValueStore(
  table: string,
  client = new DynamoDBClient({}),
  now: () => number = Date.now,
): KeyValueStore {
  const key = (k: string) => ({ pk: { S: k } });
  const item = (k: string, value: string, expiresAt?: number): Record<string, AttributeValue> => ({
    ...key(k),
    v: { S: value },
    ...(expiresAt === undefined
      ? {}
      : { exp: { N: String(expiresAt) }, expiresAt: { N: String(Math.ceil(expiresAt / 1000)) } }),
  });
  const live = (found: Record<string, AttributeValue> | undefined): string | undefined => {
    if (!found) return undefined;
    const exp = found['exp']?.N;
    if (exp !== undefined && Number(exp) <= now()) return undefined;
    return found['v']?.S;
  };
  const get = async (k: string) => {
    const out = await client.send(
      new GetItemCommand({ TableName: table, Key: key(k), ConsistentRead: true }),
    );
    return live(out.Item);
  };
  return {
    get,
    async put(k, value, expiresAt) {
      await client.send(new PutItemCommand({ TableName: table, Item: item(k, value, expiresAt) }));
    },
    async take(k) {
      // Apagar devolvendo o item antigo é atômico: só uma instância recebe o valor.
      const out = await client.send(
        new DeleteItemCommand({ TableName: table, Key: key(k), ReturnValues: 'ALL_OLD' }),
      );
      return live(out.Attributes);
    },
    async putIfAbsent(k, value, expiresAt) {
      try {
        await client.send(
          new PutItemCommand({
            TableName: table,
            Item: item(k, value, expiresAt),
            ConditionExpression: 'attribute_not_exists(pk) OR exp <= :now',
            ExpressionAttributeValues: { ':now': { N: String(now()) } },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          }),
        );
        return undefined;
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) return live(error.Item) ?? (await get(k));
        throw error;
      }
    },
    async delete(k) {
      await client.send(new DeleteItemCommand({ TableName: table, Key: key(k) }));
    },
  };
}

/**
 * Lê segredos do Parameter Store (SecureString), uma vez, na partida da Lambda. Devolve só os
 * que existem; quem chama decide o que fazer se faltar algum.
 */
export async function readSecureParameters(
  names: string[],
  client = new SSMClient({}),
): Promise<Record<string, string>> {
  const out = await client.send(new GetParametersCommand({ Names: names, WithDecryption: true }));
  const found: Record<string, string> = {};
  for (const p of out.Parameters ?? []) if (p.Name && p.Value) found[p.Name] = p.Value;
  return found;
}

/**
 * Cifra do token entre as Lambdas com a chave KMS do serviço. O contexto (conta e repositório)
 * entra na cifra e fica no registro do CloudTrail; o token, não.
 */
export function kmsTokenCipher(keyId: string, client = new KMSClient({})): TokenCipher {
  return {
    async seal(token, context) {
      const out = await client.send(
        new EncryptCommand({
          KeyId: keyId,
          Plaintext: Buffer.from(token, 'utf8'),
          EncryptionContext: context,
        }),
      );
      if (!out.CiphertextBlob) throw new Error('KMS não devolveu o texto cifrado');
      return Buffer.from(out.CiphertextBlob).toString('base64');
    },
    async open(sealed, context) {
      const out = await client.send(
        new DecryptCommand({
          KeyId: keyId,
          CiphertextBlob: Buffer.from(sealed, 'base64'),
          EncryptionContext: context,
        }),
      );
      if (!out.Plaintext) throw new Error('KMS não devolveu o texto');
      return Buffer.from(out.Plaintext).toString('utf8');
    },
  };
}

/** Dispara a Lambda de análise sem esperar (InvocationType Event). */
export function lambdaInvoker(functionName: string, client = new LambdaClient({})): InvokeWorker {
  return async (event) => {
    await client.send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: 'Event',
        Payload: new TextEncoder().encode(JSON.stringify(event)),
      }),
    );
  };
}

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável de ambiente ${name} não definida`);
  return value;
}
