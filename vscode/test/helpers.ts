import { join } from 'node:path';

export const EXT_ROOT = join(import.meta.dirname, '..');
export const FIXTURES = join(EXT_ROOT, '..', 'fixtures');
export const fixture = (name: string) => join(FIXTURES, name);
