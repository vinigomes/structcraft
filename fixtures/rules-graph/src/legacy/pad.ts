import { legacyFormat } from './format';

export const pad = (s: string): string => (s.length > 10 ? legacyFormat(s.slice(1)) : ` ${s}`);
