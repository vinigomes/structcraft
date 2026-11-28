/**
 * Remove credenciais embutidas em URLs (ex.: `https://user:token@host/...`).
 * Toda URL lida de .gitmodules, .npmrc, package.json ou remotes git deve passar por aqui
 * antes de ir para log, modelo, saída de comando ou relatório.
 */
const URL_WITH_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi;

export function redactUrl(input: string): string {
  return input.replace(URL_WITH_USERINFO, (_match, scheme: string) => `${scheme}***@`);
}

/** True quando o texto contém uma URL com credencial embutida. */
export function containsCredentialUrl(input: string): boolean {
  // O marcador "***" deixado por redactUrl não conta como credencial.
  return [...input.matchAll(URL_WITH_USERINFO)].some((match) => match[2] !== '***');
}
