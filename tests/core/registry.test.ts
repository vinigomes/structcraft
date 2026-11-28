import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CommandInputError,
  CommandRegistry,
  UnknownCommandError,
  createRegistry,
} from '../../core/commands/index.js';
import { defineCommand } from '../../core/commands/types.js';

const ctx = { cwd: '/tmp' };

const echo = defineCommand({
  name: 'echo-sum',
  summary: 'Soma dois números',
  input: z.object({ a: z.number(), b: z.number().default(0) }),
  output: z.object({ sum: z.number() }),
  run: ({ a, b }) => Promise.resolve({ sum: a + b }),
});

describe('CommandRegistry', () => {
  it('invoca o comando com entrada validada e defaults aplicados', async () => {
    const registry = new CommandRegistry().register(echo);
    await expect(registry.invoke('echo-sum', { a: 2 }, ctx)).resolves.toEqual({ sum: 2 });
  });

  it('rejeita entrada inválida com CommandInputError', async () => {
    const registry = new CommandRegistry().register(echo);
    await expect(registry.invoke('echo-sum', { a: 'x' }, ctx)).rejects.toBeInstanceOf(CommandInputError);
  });

  it('acusa comando desconhecido', async () => {
    await expect(new CommandRegistry().invoke('nada', {}, ctx)).rejects.toBeInstanceOf(UnknownCommandError);
  });

  it('valida a saída: contrato quebrado é erro do comando', async () => {
    const broken = defineCommand({
      name: 'broken',
      summary: 'Devolve saída fora do contrato',
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      run: () => Promise.resolve({ ok: 'sim' } as unknown as { ok: boolean }),
    });
    const registry = new CommandRegistry().register(broken);
    await expect(registry.invoke('broken', {}, ctx)).rejects.toThrow();
  });

  it('impede nome duplicado e nome fora de kebab-case', () => {
    const registry = new CommandRegistry().register(echo);
    expect(() => registry.register(echo)).toThrow(/já registrado/);
    expect(() => registry.register({ ...echo, name: 'EchoSum' })).toThrow(/kebab-case/);
  });

  it('lista em ordem alfabética', () => {
    const names = createRegistry()
      .list()
      .map((c) => c.name);
    expect(names).toEqual([...names].sort());
    expect(names).toContain('version');
    expect(names).toContain('commands');
  });
});
