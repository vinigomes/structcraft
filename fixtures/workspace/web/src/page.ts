import { format } from '@acme/core';
import { chunk } from 'lodash';
import { readFileSync } from 'node:fs';

export const page = (): string => format(String(chunk([1, 2], 1).length) + String(readFileSync.length));
