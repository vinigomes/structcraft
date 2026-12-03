/**
 * Armazenamento chave-valor do login (contas, clientes OAuth, códigos, tokens emitidos).
 * Em memória para rodar localmente e nos testes; na AWS, uma tabela do DynamoDB com TTL.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | undefined>;
  /** `expiresAt` em milissegundos desde a época; depois disso a chave some sozinha. */
  put(key: string, value: string, expiresAt?: number): Promise<void>;
  /** Lê e apaga numa operação só, para o que só pode ser usado uma vez (códigos, refresh tokens). */
  take(key: string): Promise<string | undefined>;
  /**
   * Grava só se a chave não existe (ou já venceu). Devolve o valor que já estava lá, se havia,
   * para que duas instâncias ao mesmo tempo concordem num valor só.
   */
  putIfAbsent(key: string, value: string, expiresAt?: number): Promise<string | undefined>;
  delete(key: string): Promise<void>;
}

interface Entry {
  value: string;
  expiresAt?: number;
}

export class MemoryKeyValueStore implements KeyValueStore {
  private readonly items = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  get(key: string): Promise<string | undefined> {
    return Promise.resolve(this.live(key)?.value);
  }

  put(key: string, value: string, expiresAt?: number): Promise<void> {
    this.items.set(key, expiresAt === undefined ? { value } : { value, expiresAt });
    return Promise.resolve();
  }

  take(key: string): Promise<string | undefined> {
    const entry = this.live(key);
    this.items.delete(key);
    return Promise.resolve(entry?.value);
  }

  putIfAbsent(key: string, value: string, expiresAt?: number): Promise<string | undefined> {
    const current = this.live(key);
    if (current) return Promise.resolve(current.value);
    this.items.set(key, expiresAt === undefined ? { value } : { value, expiresAt });
    return Promise.resolve(undefined);
  }

  delete(key: string): Promise<void> {
    this.items.delete(key);
    return Promise.resolve();
  }

  private live(key: string): Entry | undefined {
    const entry = this.items.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= this.now()) {
      this.items.delete(key);
      return undefined;
    }
    return entry;
  }
}

/** Lê um JSON guardado; `undefined` se não existir ou estiver corrompido. */
export async function getJson<T>(kv: KeyValueStore, key: string): Promise<T | undefined> {
  return parse(await kv.get(key)) as T | undefined;
}

export async function takeJson<T>(kv: KeyValueStore, key: string): Promise<T | undefined> {
  return parse(await kv.take(key)) as T | undefined;
}

export function putJson(kv: KeyValueStore, key: string, value: unknown, expiresAt?: number): Promise<void> {
  return kv.put(key, JSON.stringify(value), expiresAt);
}

function parse(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
