import { Command, Option } from 'commander';

import {
  CommandInputError,
  UnknownCommandError,
  type CommandDefinition,
  type CommandRegistry,
} from '../core/commands/index.js';
import { redactUrl } from '../core/security/redact.js';
import { stableStringify } from '../core/serialize.js';
import { TOOL_NAME, TOOL_VERSION } from '../core/version.js';
import { coerceOption, optionsFromSchema } from './options.js';
import { mcpSubcommand } from './mcp.js';
import { serveSubcommand } from './serve.js';
import { uiSubcommand } from './ui.js';

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
}

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

/** Monta o programa commander com um subcomando por comando registrado. */
export function buildProgram(registry: CommandRegistry, io: CliIO, setExit: (code: number) => void) {
  const program = new Command()
    .name(TOOL_NAME)
    .description('Análise de estrutura e arquitetura de código')
    .version(TOOL_VERSION, '-V, --version', 'mostra a versão')
    .helpOption('-h, --help', 'mostra a ajuda')
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr })
    .exitOverride()
    .showHelpAfterError();

  for (const definition of registry.list()) {
    program.addCommand(buildSubcommand(definition, registry, io, setExit));
  }
  program.addCommand(
    uiSubcommand(io, setExit).configureOutput({ writeOut: io.stdout, writeErr: io.stderr }).exitOverride(),
  );
  program.addCommand(
    serveSubcommand(io, setExit).configureOutput({ writeOut: io.stdout, writeErr: io.stderr }).exitOverride(),
  );
  program.addCommand(
    mcpSubcommand(io, registry, setExit)
      .configureOutput({ writeOut: io.stdout, writeErr: io.stderr })
      .exitOverride(),
  );
  return program;
}

function buildSubcommand(
  definition: CommandDefinition,
  registry: CommandRegistry,
  io: CliIO,
  setExit: (code: number) => void,
) {
  const specs = optionsFromSchema(definition.input);
  const hasPath = specs.some((s) => s.key === 'path');
  const sub = new Command(definition.name)
    .description(definition.summary)
    .option('--json', 'saída em JSON (determinística)')
    .option('--input <json>', 'entrada completa em JSON (sobrepõe as flags)')
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr })
    .exitOverride()
    .showHelpAfterError();

  if (hasPath) sub.argument('[path]', 'pasta do repo/workspace ou structcraft.yml (padrão: .)');

  for (const spec of specs) {
    const placeholder = spec.kind === 'boolean' ? '' : ` <${spec.kind === 'json' ? 'json' : spec.key}>`;
    sub.addOption(new Option(`--${spec.flag}${placeholder}`, spec.description));
    if (spec.kind === 'boolean') sub.addOption(new Option(`--no-${spec.flag}`, `desliga --${spec.flag}`));
  }

  sub.action(async (...args: unknown[]) => {
    const opts = (hasPath ? args[1] : args[0]) as Record<string, unknown>;
    const positional = hasPath ? (args[0] as string | undefined) : undefined;
    try {
      const input = buildInput(specs, opts);
      if (positional !== undefined && input && typeof input === 'object' && !('path' in input)) {
        (input as Record<string, unknown>)['path'] = positional;
      }
      const output = await registry.invoke(definition.name, input, { cwd: io.cwd });
      const asJson = opts['json'] === true || !definition.format;
      io.stdout(asJson ? stableStringify(output) : `${definition.format?.(output) ?? ''}\n`);
      setExit(definition.exitCode?.(output) ?? EXIT_OK);
    } catch (error) {
      reportError(error, io, setExit);
    }
  });
  return sub;
}

function buildInput(specs: ReturnType<typeof optionsFromSchema>, opts: Record<string, unknown>) {
  if (typeof opts['input'] === 'string') {
    return JSON.parse(opts['input']) as unknown;
  }
  const input: Record<string, unknown> = {};
  for (const spec of specs) {
    const camel = spec.flag.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
    const value = coerceOption(spec, opts[camel]);
    if (value !== undefined) input[spec.key] = value;
  }
  return input;
}

function reportError(error: unknown, io: CliIO, setExit: (code: number) => void) {
  if (error instanceof CommandInputError || error instanceof UnknownCommandError) {
    io.stderr(`${redactUrl(error.message)}\n`);
    setExit(EXIT_USAGE);
    return;
  }
  if (error instanceof SyntaxError) {
    io.stderr(`JSON inválido em --input: ${redactUrl(error.message)}\n`);
    setExit(EXIT_USAGE);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  io.stderr(`Erro: ${redactUrl(message)}\n`);
  setExit(EXIT_ERROR);
}

/** Executa o CLI e devolve o código de saída (sem chamar process.exit, para facilitar testes). */
export async function runCli(registry: CommandRegistry, argv: string[], io: CliIO): Promise<number> {
  let exitCode = EXIT_OK;
  const program = buildProgram(registry, io, (code) => {
    exitCode = code;
  });
  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (error) {
    const code = (error as { exitCode?: number; code?: string }).exitCode;
    const kind = (error as { code?: string }).code;
    if (kind === 'commander.helpDisplayed' || kind === 'commander.version' || kind === 'commander.help') {
      return EXIT_OK;
    }
    return typeof code === 'number' && code !== 0 ? EXIT_USAGE : exitCode;
  }
  return exitCode;
}
