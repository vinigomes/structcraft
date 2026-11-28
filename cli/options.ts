import type { z } from 'zod';

export type OptionKind = 'string' | 'number' | 'boolean' | 'json';

export interface OptionSpec {
  key: string;
  flag: string;
  kind: OptionKind;
  required: boolean;
  description: string;
}

/** Converte camelCase em kebab-case para o nome da flag. */
export function toFlagName(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/**
 * Deriva as flags do CLI a partir do schema zod de entrada.
 * Tipos primitivos viram flags; o resto (arrays, objetos) recebe JSON.
 */
export function optionsFromSchema(schema: z.ZodObject): OptionSpec[] {
  return Object.entries(schema.shape)
    .map(([key, field]) => {
      const { inner, optional } = unwrap(field as z.ZodType);
      return {
        key,
        flag: toFlagName(key),
        kind: kindOf(inner),
        required: !optional,
        description: (field as z.ZodType).description ?? '',
      };
    })
    .sort((a, b) => (a.key < b.key ? -1 : 1));
}

function unwrap(schema: z.ZodType): { inner: z.ZodType; optional: boolean } {
  let current = schema;
  let optional = false;
  for (;;) {
    const def = current.def as { type: string; innerType?: z.ZodType };
    if ((def.type === 'optional' || def.type === 'default' || def.type === 'nullable') && def.innerType) {
      optional = true;
      current = def.innerType;
      continue;
    }
    return { inner: current, optional };
  }
}

function kindOf(schema: z.ZodType): OptionKind {
  const type = (schema.def as { type: string }).type;
  if (type === 'string' || type === 'enum') return 'string';
  if (type === 'number' || type === 'int') return 'number';
  if (type === 'boolean') return 'boolean';
  return 'json';
}

/** Converte o valor bruto da flag para o tipo esperado. */
export function coerceOption(spec: OptionSpec, raw: unknown): unknown {
  if (raw === undefined) return undefined;
  switch (spec.kind) {
    case 'number':
      return typeof raw === 'string' ? Number(raw) : raw;
    case 'json':
      return typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
    default:
      return raw;
  }
}
