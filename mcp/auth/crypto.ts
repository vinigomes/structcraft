import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** Segredo aleatório em base64url (tokens, códigos, ids). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Hash dos tokens emitidos: o banco nunca guarda o token em si. */
export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('base64url');
}

/** Desafio PKCE S256 de um verificador. */
export function s256(verifier: string): string {
  return sha256(verifier);
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Cifra os tokens dos provedores (GitHub) antes de irem para o banco. O `context` entra como
 * dado autenticado: um token cifrado para uma conta não abre em nome de outra. Na AWS, a mesma
 * interface fica sobre o KMS.
 */
export interface Sealer {
  seal(plain: string, context: string): Promise<string>;
  open(sealed: string, context: string): Promise<string>;
}

/** AES-256-GCM com chave local (derivada da chave do serviço). */
export class AesGcmSealer implements Sealer {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('A chave de cifra precisa de 32 bytes.');
  }

  seal(plain: string, context: string): Promise<string> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Promise.resolve(`v1.${Buffer.concat([iv, tag, body]).toString('base64url')}`);
  }

  open(sealed: string, context: string): Promise<string> {
    try {
      return Promise.resolve(this.openSync(sealed, context));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private openSync(sealed: string, context: string): string {
    if (!sealed.startsWith('v1.')) throw new Error('Formato de cifra desconhecido.');
    const raw = Buffer.from(sealed.slice(3), 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }
}

/** Chaves derivadas da chave do serviço: uma para cifrar tokens, outra para assinar links. */
export function deriveKeys(master: Buffer): { sealing: Buffer; signing: Buffer } {
  if (master.length < 32) throw new Error('A chave do serviço precisa de pelo menos 32 bytes.');
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', master, 'structcraft', info, 32));
  return { sealing: derive('sealing-v1'), signing: derive('signing-v1') };
}

/** Assina um conteúdo curto com HMAC-SHA256 (links assinados da interface). */
export function sign(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload, 'utf8').digest('base64url');
}
