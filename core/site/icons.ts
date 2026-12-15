import { APPLE_TOUCH_ICON_BASE64, FAVICON_ICO_BASE64, FAVICON_SVG } from './favicon.js';

/** Um arquivo de ícone servido pelo site: tipo e conteúdo (texto ou base64). */
export interface IconFile {
  type: string;
  body: string;
  encoding: 'utf8' | 'base64';
}

const FILES: Record<string, IconFile> = {
  '/favicon.svg': { type: 'image/svg+xml', body: FAVICON_SVG, encoding: 'utf8' },
  '/favicon.ico': { type: 'image/x-icon', body: FAVICON_ICO_BASE64, encoding: 'base64' },
  '/apple-touch-icon.png': { type: 'image/png', body: APPLE_TOUCH_ICON_BASE64, encoding: 'base64' },
};

/** Arquivo de ícone para o caminho pedido, ou `undefined` se o caminho não é de ícone. */
export function iconFile(path: string): IconFile | undefined {
  return Object.hasOwn(FILES, path) ? FILES[path] : undefined;
}

/** Nomes dos arquivos de ícone, para copiar num site estático. */
export const ICON_FILE_NAMES = Object.keys(FILES).map((path) => path.slice(1));

/**
 * Tags do `<head>` para o favicon. `base` é onde os arquivos ficam: `/` no site online,
 * `''` (relativo) no site estático.
 */
export function faviconLinks(base = '/'): string {
  return [
    `<link rel="icon" href="${base}favicon.ico" sizes="32x32" />`,
    `<link rel="icon" href="${base}favicon.svg" type="image/svg+xml" />`,
    `<link rel="apple-touch-icon" href="${base}apple-touch-icon.png" />`,
  ].join('\n');
}

/** O SVG do favicon como `data:` URI, para páginas que precisam ser um arquivo só. */
export const FAVICON_DATA_URI = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;
