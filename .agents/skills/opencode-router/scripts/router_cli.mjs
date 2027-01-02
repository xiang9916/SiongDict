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

const VERSION = '1.4.0';

const USAGE = `Usage: opencode-router <command> [options]

Commands:
  explore | route_explore       Read-only exploration (--question, --workspace, --target-path, --target-paths, --max-chars, --profile, --async, --prefer-paid, --deadline-sec, --idle-timeout-sec)
  implement | route_implement   Implementation task (--spec, --spec-file, --session-id, --timeout-sec, --workspace, --allowed-file, --allowed-files, --verify, --verify-command, --profile, --review-after-verify, --async, --prefer-paid, --deadline-sec, --idle-timeout-sec, --queue-timeout-sec)
  verify | route_verify         Verify a command or goal (--command, --goal, --command-or-goal, --workspace)
  swarm | route_swarm           Parallel sharded fan-out/fan-in (--mode, --shared-sop, --sop-file, --tasks, --tasks-file, --profile, --max-concurrency, --isolate-worktree, --fail-fast, --workspace, --async, --prefer-paid, --deadline-sec, --idle-timeout-sec, --queue-timeout-sec)
  review | route_review         L3 Critic adversarial review (--mode, --content, --content-file, --target-path, --target-paths, --diff-ref, --focus-area, --focus-areas, --strictness, --use-scout, --no-scout, --multimodal, --no-multimodal, --multimodal-mode, --attachment, --attachments, --workspace, --async, --prefer-paid, --deadline-sec, --idle-timeout-sec)
  workflow | wf | route_workflow  Declarative multi-stage workflow (--plan, --plan-file, --stages, --stages-file, --title, --goal, --workspace/-w, --initial-blackboard, --initial-blackboard-file, --max-reworks, --max-total-reworks, --resume, --workflow-id, --decisions, --decisions-file, --resolve-blocker, --no-resolve-all-blockers, --stage-overrides, --stage-overrides-file, --no-retry-paused, --prefer-paid, --deadline-sec)
  blackboard | bb | router_blackboard  Orchestrator blackboard (--scope-id/--scope, --list, --read, --write, --resolve, --entry-id, --type, --severity, --status, --stage-id, --authority, --title, --content, --content-file, --refs, --ref, --contract-key, --resolves, --decision-entry-id)
  wait | route_wait             Wait for an async task (--task-id, --wait-sec)
  cancel | route_cancel         Cancel a running async task (--task-id)
  task | router_task            Look up a task by id (--task-id)
  recent-tasks | recent_tasks | router_recent_tasks  List recent tasks (--limit, --status, --tool)
  status | router_status        Show router status

Global options:
  --config <path>               Router config path
  --conversation-id <id>        Conversation key for conversation-scoped free/paid cooldowns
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
  swarm: 'swarm',
  route_swarm: 'swarm',
  review: 'review',
  route_review: 'review',
  workflow: 'workflow',
  wf: 'workflow',
  route_workflow: 'workflow',
  blackboard: 'blackboard',
  bb: 'blackboard',
  router_blackboard: 'blackboard',
  wait: 'wait',
  route_wait: 'wait',
  cancel: 'cancel',
  route_cancel: 'cancel',
  task: 'task',
  router_task: 'task',
  'recent-tasks': 'recent-tasks',
  recent_tasks: 'recent-tasks',
  router_recent_tasks: 'recent-tasks',
  status: 'status',
  router_status: 'status',
};

const TOOL_BY_COMMAND = {
  explore: 'route_explore',
  implement: 'route_implement',
  verify: 'route_verify',
  swarm: 'route_swarm',
  review: 'route_review',
  workflow: 'route_workflow',
  blackboard: 'router_blackboard',
  wait: 'route_wait',
  cancel: 'route_cancel',
  task: 'router_task',
  'recent-tasks': 'router_recent_tasks',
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
  '--conversation-id',
  '--json',
  '--json-input',
  '--question',
  '--workspace',
  '--workspace-dir',
  '--target-path',
  '--target-paths',
  '--max-chars',
  '--profile',
  '--spec',
  '--spec-file',
  '--session',
  '--session-id',
  '--timeout',
  '--timeout-sec',
  '--allowed-file',
  '--allowed-files',
  '--verify',
  '--verify-command',
  '--review-after-verify',
  '--command',
  '--goal',
  '--command-or-goal',
  '--mode',
  '--shared-sop',
  '--sop-file',
  '--tasks',
  '--tasks-file',
  '--max-concurrency',
  '--isolate-worktree',
  '--fail-fast',
  '--content',
  '--content-file',
  '--diff-ref',
  '--focus-area',
  '--focus-areas',
  '--strictness',
  '--use-scout',
  '--no-scout',
  '--async',
  '--prefer-paid',
  '--deadline-sec',
  '--idle-timeout-sec',
  '--queue-timeout-sec',
  '--task-id',
  '--wait-sec',
  '--limit',
  '--status',
  '--tool',
  '--multimodal',
  '--no-multimodal',
  '--multimodal-mode',
  '--attachment',
  '--attachments',
  '-w',
  '--plan',
  '--plan-file',
  '--stages',
  '--stages-file',
  '--title',
  '--initial-blackboard',
  '--initial-blackboard-file',
  '--max-reworks',
  '--max-total-reworks',
  '--resume',
  '--workflow-id',
  '--decisions',
  '--decisions-file',
  '--resolve-blocker',
  '--no-resolve-all-blockers',
  '--stage-overrides',
  '--stage-overrides-file',
  '--no-retry-paused',
  '--no-blackboard',
  '--scope-id',
  '--scope',
  '--list',
  '--read',
  '--write',
  '--resolve',
  '--entry-id',
  '--type',
  '--severity',
  '--stage-id',
  '--authority',
  '--refs',
  '--ref',
  '--contract-key',
  '--resolves',
  '--decision-entry-id',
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

function parseJsonArray(text, sourceLabel) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new CliArgumentError(`Invalid JSON for ${sourceLabel}: ${err.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new CliArgumentError(`${sourceLabel} must be a JSON array`);
  }
  return parsed;
}

function parseAnyJson(text, sourceLabel) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new CliArgumentError(`Invalid JSON for ${sourceLabel}: ${err.message}`);
  }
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

function readTextFile(filePath, label) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const readErr = new Error(`Failed to read ${label} ${filePath}: ${err.message}`);
    readErr.exitCode = 1;
    throw readErr;
  }
}

function validateRequired(command, input) {
  if (command === 'explore') {
    if (typeof input.question !== 'string' || !input.question.trim()) {
      throw new CliArgumentError('explore requires a non-empty --question (or positional question)');
    }
  } else if (command === 'implement') {
    const hasSpec = typeof input.spec === 'string' && Boolean(input.spec.trim());
    const hasSession = typeof input.session_id === 'string' && Boolean(input.session_id.trim());
    if (!hasSpec && !hasSession) {
      throw new CliArgumentError('implement requires a non-empty --spec, --spec-file, or --session-id');
    }
  } else if (command === 'verify') {
    if (typeof input.command_or_goal !== 'string' || !input.command_or_goal.trim()) {
      throw new CliArgumentError(
        'verify requires a non-empty --command, --goal, --command-or-goal (or positional argument)',
      );
    }
  } else if (command === 'swarm') {
    if (input.mode !== 'readonly' && input.mode !== 'write') {
      throw new CliArgumentError('swarm requires --mode readonly or --mode write');
    }
    if (typeof input.shared_sop !== 'string' || !input.shared_sop.trim()) {
      throw new CliArgumentError('swarm requires a non-empty --shared-sop or --sop-file');
    }
    if (!Array.isArray(input.tasks) || input.tasks.length === 0) {
      throw new CliArgumentError('swarm requires a non-empty --tasks or --tasks-file JSON array');
    }
  } else if (command === 'review') {
    if (input.mode !== 'spec_review' && input.mode !== 'diff_review' && input.mode !== 'doc_review') {
      throw new CliArgumentError('review requires --mode spec_review, diff_review, or doc_review');
    }
    if (typeof input.content !== 'string' || !input.content.trim()) {
      throw new CliArgumentError('review requires a non-empty --content or --content-file');
    }
  } else if (command === 'workflow') {
    if (input.resume === true) {
      if (typeof input.workflow_id !== 'string' || !input.workflow_id.trim()) {
        throw new CliArgumentError('workflow --resume requires a non-empty --workflow-id');
      }
    } else if (!Array.isArray(input.stages) || input.stages.length === 0) {
      throw new CliArgumentError(
        'workflow requires a non-empty stages array (--plan, --plan-file, --stages, or --stages-file)',
      );
    }
  } else if (command === 'blackboard') {
    const action =
      typeof input.action === 'string' && input.action.trim() ? input.action.trim() : null;
    if (!action || !['list', 'read', 'write', 'resolve'].includes(action)) {
      throw new CliArgumentError('blackboard requires --list, --read, --write, or --resolve');
    }
    const has = (field) => typeof input[field] === 'string' && Boolean(input[field].trim());
    if (action === 'read') {
      if (!has('scope_id')) {
        throw new CliArgumentError('blackboard --read requires a non-empty --scope-id');
      }
    } else if (action === 'write') {
      if (!has('scope_id') || !has('type') || !has('title') || !has('content')) {
        throw new CliArgumentError(
          'blackboard --write requires --scope-id, --type, --title, and --content/--content-file',
        );
      }
    } else if (action === 'resolve') {
      if (!has('scope_id') || !has('entry_id')) {
        throw new CliArgumentError('blackboard --resolve requires --scope-id and --entry-id');
      }
    }
  } else if (command === 'wait' || command === 'cancel' || command === 'task') {
    if (typeof input.task_id !== 'string' || !input.task_id.trim()) {
      throw new CliArgumentError(`${command} requires a non-empty --task-id (or positional task_id)`);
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
  const planInput = {};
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
      if (name === '--conversation-id') {
        const value = takeValue();
        if (typeof value !== 'string' || !value.trim()) {
          throw new CliArgumentError('--conversation-id must be a non-empty string');
        }
        cliInput.conversation_id = value.trim();
        continue;
      }
      if (name === '--json' || name === '--json-input') {
        jsonInput = parseJsonObject(takeValue(), name);
        continue;
      }

      if (!command) {
        throw new CliArgumentError(`Unknown option before subcommand: ${name}`);
      }

      if (name === '--workspace' || name === '--workspace-dir' || name === '-w') {
        cliInput.workspace_dir = takeValue();
        continue;
      }

      if (
        command === 'explore' ||
        command === 'implement' ||
        command === 'swarm' ||
        command === 'review' ||
        command === 'workflow'
      ) {
        if (name === '--async') {
          noValue();
          cliInput.async = true;
          continue;
        }
        if (name === '--prefer-paid') {
          noValue();
          cliInput.prefer_paid = true;
          continue;
        }
        if (name === '--deadline-sec') {
          const raw = takeValue();
          const num = Number(raw.trim());
          if (!Number.isFinite(num) || num <= 0) {
            throw new CliArgumentError(`--deadline-sec must be a positive number: ${raw}`);
          }
          cliInput.deadline_sec = num;
          continue;
        }
        if (name === '--idle-timeout-sec') {
          const raw = takeValue();
          const num = Number(raw.trim());
          if (!Number.isFinite(num) || num < 0) {
            throw new CliArgumentError(`--idle-timeout-sec must be a non-negative number: ${raw}`);
          }
          cliInput.idle_timeout_sec = num;
          continue;
        }
        if ((command === 'implement' || command === 'swarm') && name === '--queue-timeout-sec') {
          const raw = takeValue();
          const num = Number(raw.trim());
          if (!Number.isFinite(num) || num <= 0) {
            throw new CliArgumentError(`--queue-timeout-sec must be a positive number: ${raw}`);
          }
          cliInput.queue_timeout_sec = num;
          continue;
        }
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
        if (name === '--profile') {
          cliInput.profile = takeValue();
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
          cliInput.spec = readTextFile(takeValue(), 'spec file');
          continue;
        }
        if (name === '--session' || name === '--session-id') {
          cliInput.session_id = takeValue();
          continue;
        }
        if (name === '--timeout' || name === '--timeout-sec') {
          const raw = takeValue();
          const num = Number(raw.trim());
          if (!Number.isFinite(num) || num <= 0) {
            throw new CliArgumentError(`${name} must be a positive number: ${raw}`);
          }
          cliInput.timeout_sec = num;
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
        if (name === '--profile') {
          cliInput.profile = takeValue();
          continue;
        }
        if (name === '--review-after-verify') {
          noValue();
          cliInput.review_after_verify = true;
          continue;
        }
      } else if (command === 'verify') {
        if (name === '--command' || name === '--goal' || name === '--command-or-goal') {
          cliInput.command_or_goal = takeValue();
          continue;
        }
      } else if (command === 'swarm') {
        if (name === '--mode') {
          cliInput.mode = takeValue();
          continue;
        }
        if (name === '--shared-sop') {
          cliInput.shared_sop = takeValue();
          continue;
        }
        if (name === '--sop-file') {
          cliInput.shared_sop = readTextFile(takeValue(), 'SOP file');
          continue;
        }
        if (name === '--tasks') {
          cliInput.tasks = parseJsonArray(takeValue(), '--tasks');
          continue;
        }
        if (name === '--tasks-file') {
          const filePath = takeValue();
          cliInput.tasks = parseJsonArray(readTextFile(filePath, 'tasks file'), '--tasks-file');
          continue;
        }
        if (name === '--profile') {
          cliInput.profile = takeValue();
          continue;
        }
        if (name === '--max-concurrency') {
          const raw = takeValue();
          const s = raw.trim();
          if (!/^[+-]?\d+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s) <= 0) {
            throw new CliArgumentError(`--max-concurrency must be a positive integer: ${raw}`);
          }
          cliInput.max_concurrency = Number(s);
          continue;
        }
        if (name === '--isolate-worktree') {
          noValue();
          cliInput.isolate_worktree = true;
          continue;
        }
        if (name === '--fail-fast') {
          noValue();
          cliInput.fail_fast = true;
          continue;
        }
        if (name === '--no-blackboard') {
          noValue();
          cliInput.blackboard_enabled = false;
          continue;
        }
        if (name === '--initial-blackboard') {
          cliInput.initial_blackboard = parseJsonArray(takeValue(), '--initial-blackboard');
          continue;
        }
        if (name === '--initial-blackboard-file') {
          const filePath = takeValue();
          cliInput.initial_blackboard = parseJsonArray(
            readTextFile(filePath, 'initial blackboard file'),
            '--initial-blackboard-file',
          );
          continue;
        }
      } else if (command === 'workflow') {
        const applyPlan = (parsed, label) => {
          if (Array.isArray(parsed)) {
            planInput.stages = parsed;
            return;
          }
          if (isPlainObject(parsed)) {
            for (const key of [
              'stages',
              'title',
              'goal',
              'initial_blackboard',
              'max_total_reworks',
            ]) {
              if (parsed[key] !== undefined) planInput[key] = parsed[key];
            }
            return;
          }
          throw new CliArgumentError(`${label} must be a JSON object or array`);
        };
        if (name === '--plan') {
          applyPlan(parseAnyJson(takeValue(), '--plan'), '--plan');
          continue;
        }
        if (name === '--plan-file') {
          const filePath = takeValue();
          applyPlan(parseAnyJson(readTextFile(filePath, 'plan file'), '--plan-file'), '--plan-file');
          continue;
        }
        if (name === '--stages') {
          cliInput.stages = parseJsonArray(takeValue(), '--stages');
          continue;
        }
        if (name === '--stages-file') {
          const filePath = takeValue();
          cliInput.stages = parseJsonArray(
            readTextFile(filePath, 'stages file'),
            '--stages-file',
          );
          continue;
        }
        if (name === '--title') {
          cliInput.title = takeValue();
          continue;
        }
        if (name === '--goal') {
          cliInput.goal = takeValue();
          continue;
        }
        if (name === '--initial-blackboard') {
          cliInput.initial_blackboard = parseJsonArray(takeValue(), '--initial-blackboard');
          continue;
        }
        if (name === '--initial-blackboard-file') {
          const filePath = takeValue();
          cliInput.initial_blackboard = parseJsonArray(
            readTextFile(filePath, 'initial blackboard file'),
            '--initial-blackboard-file',
          );
          continue;
        }
        if (name === '--max-reworks' || name === '--max-total-reworks') {
          const raw = takeValue();
          const s = raw.trim();
          if (!/^[+-]?\d+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s) < 0) {
            throw new CliArgumentError(`${name} must be a non-negative integer: ${raw}`);
          }
          cliInput.max_total_reworks = Number(s);
          continue;
        }
        if (name === '--resume') {
          noValue();
          cliInput.resume = true;
          continue;
        }
        if (name === '--workflow-id') {
          cliInput.workflow_id = takeValue();
          continue;
        }
        if (name === '--decisions') {
          cliInput.decisions = parseAnyJson(takeValue(), '--decisions');
          continue;
        }
        if (name === '--decisions-file') {
          const filePath = takeValue();
          cliInput.decisions = parseAnyJson(readTextFile(filePath, 'decisions file'), '--decisions-file');
          continue;
        }
        if (name === '--resolve-blocker') {
          setArrayFlag(cliInput, 'resolve_blocker_ids', [takeValue()]);
          continue;
        }
        if (name === '--no-resolve-all-blockers') {
          noValue();
          cliInput.resolve_all_blockers = false;
          continue;
        }
        if (name === '--stage-overrides') {
          cliInput.stage_overrides = parseJsonObject(takeValue(), '--stage-overrides');
          continue;
        }
        if (name === '--stage-overrides-file') {
          const filePath = takeValue();
          cliInput.stage_overrides = parseJsonObject(
            readTextFile(filePath, 'stage overrides file'),
            '--stage-overrides-file',
          );
          continue;
        }
        if (name === '--no-retry-paused') {
          noValue();
          cliInput.retry_paused_stages = false;
          continue;
        }
      } else if (command === 'blackboard') {
        if (name === '--scope-id' || name === '--scope') {
          cliInput.scope_id = takeValue();
          continue;
        }
        if (name === '--list') {
          noValue();
          cliInput.action = 'list';
          continue;
        }
        if (name === '--read') {
          noValue();
          cliInput.action = 'read';
          continue;
        }
        if (name === '--write') {
          noValue();
          cliInput.action = 'write';
          continue;
        }
        if (name === '--resolve') {
          cliInput.action = 'resolve';
          cliInput.entry_id = takeValue();
          continue;
        }
        if (name === '--entry-id') {
          cliInput.entry_id = takeValue();
          continue;
        }
        if (name === '--type') {
          cliInput.type = takeValue();
          continue;
        }
        if (name === '--severity') {
          cliInput.severity = takeValue();
          continue;
        }
        if (name === '--status') {
          cliInput.status = takeValue();
          continue;
        }
        if (name === '--stage-id') {
          cliInput.stage_id = takeValue();
          continue;
        }
        if (name === '--authority') {
          cliInput.authority = takeValue();
          continue;
        }
        if (name === '--title') {
          cliInput.title = takeValue();
          continue;
        }
        if (name === '--content') {
          cliInput.content = takeValue();
          continue;
        }
        if (name === '--content-file') {
          cliInput.content = readTextFile(takeValue(), 'content file');
          continue;
        }
        if (name === '--refs') {
          setArrayFlag(cliInput, 'refs', splitCommaList(takeValue()));
          continue;
        }
        if (name === '--ref') {
          setArrayFlag(cliInput, 'refs', [takeValue()]);
          continue;
        }
        if (name === '--contract-key') {
          cliInput.contract_key = takeValue();
          continue;
        }
        if (name === '--resolves') {
          cliInput.resolves_entry_id = takeValue();
          continue;
        }
        if (name === '--decision-entry-id') {
          cliInput.decision_entry_id = takeValue();
          continue;
        }
      } else if (command === 'review') {
        if (name === '--mode') {
          cliInput.mode = takeValue();
          continue;
        }
        if (name === '--content') {
          cliInput.content = takeValue();
          continue;
        }
        if (name === '--content-file') {
          cliInput.content = readTextFile(takeValue(), 'content file');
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
        if (name === '--diff-ref') {
          cliInput.diff_ref = takeValue();
          continue;
        }
        if (name === '--focus-area') {
          setArrayFlag(cliInput, 'focus_areas', [takeValue()]);
          continue;
        }
        if (name === '--focus-areas') {
          setArrayFlag(cliInput, 'focus_areas', splitCommaList(takeValue()));
          continue;
        }
        if (name === '--strictness') {
          cliInput.strictness = takeValue();
          continue;
        }
        if (name === '--use-scout') {
          noValue();
          cliInput.use_scout = true;
          continue;
        }
        if (name === '--no-scout') {
          noValue();
          cliInput.use_scout = false;
          continue;
        }
        if (name === '--multimodal') {
          noValue();
          cliInput.multimodal = 'force';
          continue;
        }
        if (name === '--no-multimodal') {
          noValue();
          cliInput.multimodal = 'off';
          continue;
        }
        if (name === '--multimodal-mode') {
          const raw = takeValue();
          const mm = raw.trim().toLowerCase();
          if (mm !== 'auto' && mm !== 'force' && mm !== 'off') {
            throw new CliArgumentError(`--multimodal-mode must be auto, force, or off: ${raw}`);
          }
          cliInput.multimodal = mm;
          continue;
        }
        if (name === '--attachment') {
          setArrayFlag(cliInput, 'attachments', [takeValue()]);
          continue;
        }
        if (name === '--attachments') {
          setArrayFlag(cliInput, 'attachments', splitCommaList(takeValue()));
          continue;
        }
      } else if (command === 'wait') {
        if (name === '--task-id') {
          cliInput.task_id = takeValue();
          continue;
        }
        if (name === '--wait-sec') {
          const raw = takeValue();
          const num = Number(raw.trim());
          if (!Number.isFinite(num) || num < 0) {
            throw new CliArgumentError(`--wait-sec must be a non-negative number: ${raw}`);
          }
          cliInput.wait_sec = num;
          continue;
        }
      } else if (command === 'cancel' || command === 'task') {
        if (name === '--task-id') {
          cliInput.task_id = takeValue();
          continue;
        }
      } else if (command === 'recent-tasks') {
        if (name === '--limit') {
          const raw = takeValue();
          const s = raw.trim();
          if (!/^[+-]?\d+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s) <= 0) {
            throw new CliArgumentError(`--limit must be a positive integer: ${raw}`);
          }
          cliInput.limit = Number(s);
          continue;
        }
        if (name === '--status') {
          cliInput.status = takeValue();
          continue;
        }
        if (name === '--tool') {
          cliInput.tool = takeValue();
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

  for (const key of Object.keys(planInput)) {
    if (!Object.prototype.hasOwnProperty.call(cliInput, key)) {
      cliInput[key] = planInput[key];
    }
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
  } else if (command === 'wait' || command === 'cancel' || command === 'task') {
    if (positionals.length > 0) {
      if (Object.prototype.hasOwnProperty.call(cliInput, 'task_id')) {
        throw new CliArgumentError(
          `Unexpected positional argument: ${positionals[0]} (already provided via --task-id)`,
        );
      }
      if (positionals.length > 1) {
        throw new CliArgumentError(
          `Unexpected extra positional arguments: ${positionals.slice(1).join(' ')}`,
        );
      }
      cliInput.task_id = positionals[0];
    }
  } else if (positionals.length > 0) {
    throw new CliArgumentError(`Unexpected positional argument for ${command}: ${positionals[0]}`);
  }

  const input = { ...jsonInput, ...cliInput };
  if (
    command === 'blackboard' &&
    (!input.action || (typeof input.action === 'string' && !input.action.trim()))
  ) {
    input.action = input.scope_id ? 'read' : 'list';
  }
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

    if (
      parsed.command === 'blackboard' &&
      (!input.action || (typeof input.action === 'string' && !input.action.trim()))
    ) {
      input.action = input.scope_id ? 'read' : 'list';
    }

    validateRequired(parsed.command, input);

    const hasInjectedRouter = Boolean(d.router && typeof d.router === 'object');
    if (input.async === true && !hasInjectedRouter) {
      throw new CliArgumentError(
        "--async requires the long-lived MCP server; standalone CLI is one-shot. Run the command in the background in your shell and use 'opencode-router task <id>' or 'recent-tasks' to inspect persisted results.",
      );
    }
    if (
      !hasInjectedRouter &&
      input.async !== true &&
      input.auto_background === undefined &&
      (parsed.command === 'explore' ||
        parsed.command === 'implement' ||
        parsed.command === 'review' ||
        parsed.command === 'swarm')
    ) {
      // A one-shot CLI process cannot keep an in-process background task alive
      // after returning, so keep synchronous sync_deadline_sec timeout behavior.
      input.auto_background = false;
    }

    const createRouterFn = typeof d.createRouter === 'function' ? d.createRouter : createRouter;
    let router;
    if (hasInjectedRouter) {
      router = d.router;
    } else {
      const routerOptions = {};
      if (parsed.configPath !== undefined) routerOptions.configPath = parsed.configPath;
      router = createRouterFn(routerOptions);
    }

    const cliCallOptions = !hasInjectedRouter ? { enforceSyncDeadline: false } : undefined;
    let result;
    switch (parsed.command) {
      case 'explore':
        result = await router.routeExplore(input, cliCallOptions);
        break;
      case 'implement':
        result = await router.routeImplement(input, cliCallOptions);
        break;
      case 'verify':
        result = await router.routeVerify(input, cliCallOptions);
        break;
      case 'swarm':
        result = await router.routeSwarm(input, cliCallOptions);
        break;
      case 'review':
        result = await router.routeReview(input, cliCallOptions);
        break;
      case 'workflow':
        result = await router.routeWorkflow(input, { enforceSyncDeadline: false });
        break;
      case 'blackboard':
        result = await router.routerBlackboard(input);
        break;
      case 'wait':
        result = await router.routeWait(input);
        break;
      case 'cancel':
        result = await router.routeCancel(input);
        break;
      case 'task':
        result = await router.routerTask(input);
        break;
      case 'recent-tasks':
        result = await router.routerRecentTasks(input);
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
