import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  DynamoDBClient,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import type { BlobStore, InvokeWorker, LockTable } from './ports.js';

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
