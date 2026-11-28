import { describe, expect, it } from 'vitest';

import { stableStringify } from '../../core/serialize.js';

describe('stableStringify', () => {
  it('ordena chaves recursivamente e termina com quebra de linha', () => {
    const a = stableStringify({ b: 1, a: { d: [{ z: 1, y: 2 }], c: true } });
    const b = stableStringify({ a: { c: true, d: [{ y: 2, z: 1 }] }, b: 1 });
    expect(a).toBe(b);
    expect(a.endsWith('\n')).toBe(true);
    expect(a.indexOf('"a"')).toBeLessThan(a.indexOf('"b"'));
  });

  it('preserva a ordem dos arrays e descarta undefined', () => {
    expect(stableStringify({ list: [3, 1, 2], gone: undefined })).toBe(
      '{\n  "list": [\n    3,\n    1,\n    2\n  ]\n}\n',
    );
  });
});
