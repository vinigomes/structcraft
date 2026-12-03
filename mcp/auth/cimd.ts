import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

/**
 * Busca de documentos de cliente (CIMD): o `client_id` do Claude e do ChatGPT é uma URL https
 * que publica o próprio registro. A busca segue regras estritas contra SSRF: só https na
 * porta padrão, sem IP privado (conferido no endereço que a conexão de fato usa), sem
 * redirecionamento, com tempo e tamanho limitados.
 */
export type DocumentFetcher = (url: string) => Promise<string>;

const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  // IPv4 mapeado em IPv6 (::ffff:a.b.c.d) cai nas faixas IPv4 acima
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** URL aceitável como client_id: https, porta padrão, com caminho, sem credencial nem fragmento. */
export function isClientIdUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.hash === '' &&
    url.pathname !== '/' &&
    isIP(url.hostname.replace(/^\[|\]$/g, '')) === 0 &&
    !/(^|\.)localhost$/i.test(url.hostname)
  );
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** `lookup` que recusa endereços privados: vale para o IP que a conexão realmente usa. */
function safeLookup(hostname: string, options: object, callback: LookupCallback): void {
  dnsLookup(hostname, { all: true }, (err, addresses) => {
    if (err) {
      callback(err, []);
      return;
    }
    const list = addresses.filter((a) => isPublicAddress(a.address));
    if (list.length === 0 || list.length !== addresses.length) {
      callback(Object.assign(new Error('Endereço não permitido'), { code: 'EBLOCKED' }), []);
      return;
    }
    const all = (options as { all?: boolean }).all === true;
    const first = list[0] as LookupAddress;
    if (all) callback(null, list);
    else callback(null, first.address, first.family);
  });
}

/** Busca real pela internet, com as regras acima. */
export const fetchClientDocument: DocumentFetcher = (url) =>
  new Promise((ok, fail) => {
    if (!isClientIdUrl(url)) {
      fail(new Error('client_id inválido'));
      return;
    }
    const req = request(
      url,
      {
        method: 'GET',
        lookup: safeLookup,
        timeout: TIMEOUT_MS,
        headers: { accept: 'application/json', 'user-agent': 'structcraft' },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          fail(new Error(`Documento do cliente respondeu ${String(res.statusCode)}`));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            req.destroy(new Error('Documento do cliente grande demais'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          ok(Buffer.concat(chunks).toString('utf8'));
        });
        res.on('error', fail);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Documento do cliente demorou demais')));
    req.on('error', fail);
    req.end();
  });
