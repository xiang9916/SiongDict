#!/usr/bin/env node
/**
 * opencode-router CLI.
 *
 * Zero-dependency Node.js ESM wrapper around the router core tools, suitable
 * for local shells and non-login Remote VM shells.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRouter } from './router_core.mjs';

const VERSION = '1.0.0';

const USAGE = `Usage: opencode-router <command> [options]

Commands:
  explore | route_explore       Read-only exploration (--question, --workspace, --target-path, --target-paths, --max-chars)
  implement | route_implement   Implementation task (--spec, --spec-file, --workspace, --allowed-file, --allowed-files, --verify, --verify-command)
  verify | route_verify         Verify a command or goal (--command, --goal, --command-or-goal, --workspace)
  status | router_status        Show router status

Global options:
  --config <path>               Router config path
  --json <json> | --json-input <json>  Tool input as a JSON object (CLI flags override)
  --stdin                       Read a JSON object tool input from stdin
  --compact                     Print single-line JSON
  --help, -h                    Show this help
  --version, -v                 Show version
`;

const SUBCOMMAND_ALIASES = {
  explore: 'explore',
  route_explore: 'explore',
  implement: 'implement',
  route_implement: 'implement',
  verify: 'verify',
  route_verify: 'verify',
  status: 'status',
  router_status: 'status',
};

const TOOL_BY_COMMAND = {
  explore: 'route_explore',
  implement: 'route_implement',
  verify: 'route_verify',
  status: 'router_status',
};

const KNOWN_FLAGS = new Set([
  '-h',
  '--help',
  '-v',
  '--version',
  '--compact',
  '--stdin',
  '--config',
  '--json',
  '--json-input',
  '--question',
  '--workspace',
  '--workspace-dir',
  '--target-path',
  '--target-paths',
  '--max-chars',
  '--spec',
  '--spec-file',
  '--allowed-file',
  '--allowed-files',
  '--verify',
  '--verify-command',
  '--command',
  '--goal',
  '--command-or-goal',
]);

class CliArgumentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliArgumentError';
    this.exitCode = 2;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonObject(text, sourceLabel) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new CliArgumentError(`Invalid JSON for ${sourceLabel}: ${err.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new CliArgumentError(`${sourceLabel} must be a JSON object`);
  }
  return parsed;
}

function splitCommaList(value) {
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function setArrayFlag(cliInput, field, values) {
  const existing = Array.isArray(cliInput[field]) ? cliInput[field] : [];
  cliInput[field] = [...existing, ...values];
}

function validateRequired(command, input) {
  if (command === 'explore') {
    if (typeof input.question !== 'string' || !input.question.trim()) {
      throw new CliArgumentError('explore requires a non-empty --question (or positional question)');
    }
  } else if (command === 'implement') {
    if (typeof input.spec !== 'string' || !input.spec.trim()) {
      throw new CliArgumentError('implement requires a non-empty --spec or --spec-file');
    }
  } else if (command === 'verify') {
    if (typeof input.command_or_goal !== 'string' || !input.command_or_goal.trim()) {
      throw new CliArgumentError(
        'verify requires a non-empty --command, --goal, --command-or-goal (or positional argument)',
      );
    }
  }
}

export function parseCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv.map((a) => String(a)) : [];
  let command = null;
  let configPath;
  let compact = false;
  let help = false;
  let version = false;
  let useStdin = false;
  let jsonInput = {};
  const cliInput = {};
  const positionals = [];
  let endOfFlags = false;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];

    if (!endOfFlags && token === '--') {
      endOfFlags = true;
      continue;
    }

    if (!endOfFlags && token.startsWith('-') && token !== '-') {
      let name = token;
      let inlineValue;
      if (token.startsWith('--')) {
        const eq = token.indexOf('=');
        if (eq !== -1) {
          name = token.slice(0, eq);
          inlineValue = token.slice(eq + 1);
        }
      }

      const takeValue = () => {
        if (inlineValue !== undefined) return inlineValue;
        if (i + 1 >= args.length) {
          throw new CliArgumentError(`Option ${name} requires a value`);
        }
        const next = args[i + 1];
        if (KNOWN_FLAGS.has(next)) {
          throw new CliArgumentError(`Option ${name} requires a value`);
        }
        i++;
        return next;
      };

      const noValue = () => {
        if (inlineValue !== undefined) {
          throw new CliArgumentError(`Option ${name} does not take a value`);
        }
      };

      if (name === '-h' || name === '--help') {
        noValue();
        help = true;
        continue;
      }
      if (name === '-v' || name === '--version') {
        noValue();
        version = true;
        continue;
      }
      if (name === '--compact') {
        noValue();
        compact = true;
        continue;
      }
      if (name === '--stdin') {
        noValue();
        useStdin = true;
        continue;
      }
      if (name === '--config') {
        configPath = takeValue();
        continue;
      }
      if (name === '--json' || name === '--json-input') {
        jsonInput = parseJsonObject(takeValue(), name);
        continue;
      }

      if (!command) {
        throw new CliArgumentError(`Unknown option before subcommand: ${name}`);
      }

      if (name === '--workspace' || name === '--workspace-dir') {
        cliInput.workspace_dir = takeValue();
        continue;
      }

      if (command === 'explore') {
        if (name === '--question') {
          cliInput.question = takeValue();
          continue;
        }
        if (name === '--target-path') {
          setArrayFlag(cliInput, 'target_paths', [takeValue()]);
          continue;
        }
        if (name === '--target-paths') {
          setArrayFlag(cliInput, 'target_paths', splitCommaList(takeValue()));
          continue;
        }
        if (name === '--max-chars') {
          const raw = takeValue();
          const s = raw.trim();
          if (!/^[+-]?\d+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s) <= 0) {
            throw new CliArgumentError(`--max-chars must be a positive integer: ${raw}`);
          }
          cliInput.max_chars = Number(s);
          continue;
        }
      } else if (command === 'implement') {
        if (name === '--spec') {
          cliInput.spec = takeValue();
          continue;
        }
        if (name === '--spec-file') {
          const specPath = takeValue();
          let content;
          try {
            content = fs.readFileSync(specPath, 'utf8');
          } catch (err) {
            const readErr = new Error(`Failed to read spec file ${specPath}: ${err.message}`);
            readErr.exitCode = 1;
            throw readErr;
          }
          cliInput.spec = content;
          continue;
        }
        if (name === '--allowed-file') {
          setArrayFlag(cliInput, 'allowed_files', [takeValue()]);
          continue;
        }
        if (name === '--allowed-files') {
          setArrayFlag(cliInput, 'allowed_files', splitCommaList(takeValue()));
          continue;
        }
        if (name === '--verify' || name === '--verify-command') {
          cliInput.verify_command = takeValue();
          continue;
        }
      } else if (command === 'verify') {
        if (name === '--command' || name === '--goal' || name === '--command-or-goal') {
          cliInput.command_or_goal = takeValue();
          continue;
        }
      }

      throw new CliArgumentError(`Unknown option for ${command}: ${name}`);
    }

    if (!command) {
      const canonical = SUBCOMMAND_ALIASES[token];
      if (!canonical) {
        throw new CliArgumentError(`Unknown subcommand: ${token}`);
      }
      command = canonical;
      continue;
    }

    positionals.push(token);
  }

  if (help) {
    return {
      command,
      tool: command ? TOOL_BY_COMMAND[command] : null,
      input: { ...jsonInput, ...cliInput },
      cliInput,
      jsonInput,
      configPath,
      compact,
      help: true,
      version: false,
      useStdin,
    };
  }

  if (version) {
    return {
      command,
      tool: command ? TOOL_BY_COMMAND[command] : null,
      input: { ...jsonInput, ...cliInput },
      cliInput,
      jsonInput,
      configPath,
      compact,
      help: false,
      version: true,
      useStdin,
    };
  }

  if (!command) {
    throw new CliArgumentError('Missing subcommand. Use --help for usage.');
  }

  if (command === 'explore' || command === 'verify') {
    const field = command === 'explore' ? 'question' : 'command_or_goal';
    const flagLabel = command === 'explore' ? '--question' : '--command/--goal';
    if (positionals.length > 0) {
      if (Object.prototype.hasOwnProperty.call(cliInput, field)) {
        throw new CliArgumentError(
          `Unexpected positional argument: ${positionals[0]} (already provided via ${flagLabel})`,
        );
      }
      if (positionals.length > 1) {
        throw new CliArgumentError(
          `Unexpected extra positional arguments: ${positionals.slice(1).join(' ')}`,
        );
      }
      cliInput[field] = positionals[0];
    }
  } else if (positionals.length > 0) {
    throw new CliArgumentError(`Unexpected positional argument for ${command}: ${positionals[0]}`);
  }

  const input = { ...jsonInput, ...cliInput };
  if (!useStdin) {
    validateRequired(command, input);
  }

  return {
    command,
    tool: TOOL_BY_COMMAND[command],
    input,
    cliInput,
    jsonInput,
    configPath,
    compact,
    help: false,
    version: false,
    useStdin,
  };
}

function writeOut(deps, text) {
  if (typeof deps.writeStdout === 'function') return deps.writeStdout(text);
  const dest = deps.stdout;
  if (typeof dest === 'function') return dest(text);
  if (Array.isArray(dest)) return dest.push(text);
  if (dest && typeof dest.write === 'function') return dest.write(text);
  return process.stdout.write(text);
}

function writeErr(deps, text) {
  if (typeof deps.writeStderr === 'function') return deps.writeStderr(text);
  const dest = deps.stderr;
  if (typeof dest === 'function') return dest(text);
  if (Array.isArray(dest)) return dest.push(text);
  if (dest && typeof dest.write === 'function') return dest.write(text);
  return process.stderr.write(text);
}

async function readStdinText(deps) {
  if (typeof deps.readStdin === 'function') {
    const value = await deps.readStdin();
    return value === null || value === undefined ? '' : String(value);
  }
  const source = deps.stdin !== undefined ? deps.stdin : process.stdin;
  if (typeof source === 'string') return source;
  if (Buffer.isBuffer(source)) return source.toString('utf8');
  if (source === null || source === undefined) return '';

  if (typeof source[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const chunk of source) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  if (typeof source.on === 'function') {
    return new Promise((resolve, reject) => {
      let data = '';
      source.setEncoding?.('utf8');
      source.on('data', (chunk) => {
        data += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      });
      source.on('end', () => resolve(data));
      source.on('error', reject);
    });
  }

  return String(source);
}

export async function runCli(argv = [], deps = {}) {
  const d = isPlainObject(deps) ? deps : {};
  try {
    const parsed = parseCliArgs(argv);

    if (parsed.help) {
      writeOut(d, USAGE);
      return 0;
    }
    if (parsed.version) {
      writeOut(d, `opencode-router ${VERSION}\n`);
      return 0;
    }

    let input = { ...parsed.input };
    if (parsed.useStdin) {
      const raw = await readStdinText(d);
      const stdinObject = parseJsonObject(raw, 'stdin');
      input = { ...parsed.jsonInput, ...stdinObject, ...parsed.cliInput };
    }

    validateRequired(parsed.command, input);

    const createRouterFn = typeof d.createRouter === 'function' ? d.createRouter : createRouter;
    let router;
    if (d.router && typeof d.router === 'object') {
      router = d.router;
    } else {
      const routerOptions = {};
      if (parsed.configPath !== undefined) routerOptions.configPath = parsed.configPath;
      router = createRouterFn(routerOptions);
    }

    let result;
    switch (parsed.command) {
      case 'explore':
        result = await router.routeExplore(input);
        break;
      case 'implement':
        result = await router.routeImplement(input);
        break;
      case 'verify':
        result = await router.routeVerify(input);
        break;
      case 'status':
        result = await router.routerStatus();
        break;
      default:
        throw new CliArgumentError(`Unknown subcommand: ${parsed.command}`);
    }

    const output = parsed.compact ? JSON.stringify(result) : JSON.stringify(result, null, 2);
    writeOut(d, `${output}\n`);
    return 0;
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    if (err instanceof CliArgumentError || err?.exitCode === 2) {
      writeErr(d, `error: ${message}\n`);
      return 2;
    }
    writeErr(d, `error: ${message}\n`);
    return 1;
  }
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const current = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(entry) === fs.realpathSync(current);
  } catch {
    return path.resolve(entry) === current;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`error: ${err?.message || String(err)}\n`);
      process.exitCode = 1;
    });
}
