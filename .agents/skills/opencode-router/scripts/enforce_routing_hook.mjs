#!/usr/bin/env node
/**
 * opencode-router mandatory hierarchical routing enforcement hook.
 *
 * Compatible with Antigravity Lifecycle Hooks (hooks.json):
 *   - SessionStart: injects a concise system reminder about mandatory delegation
 *   - PreToolUse: hard-blocks direct workspace edits, broad file reads, and
 *     wide codebase searches in L0 so all exploration and implementation MUST
 *     go through opencode-router (MCP tools in local mode, CLI in remote mode).
 *
 * Supports both hook payload schemas:
 *   - { hookEventName, toolCall: { name, args } }
 *   - { hook_event_name | hookEventName, tool_name, tool_input }
 *
 * Moderate relaxation (configurable via router-config.json):
 *   - *.md and lightweight config files (*.json, *.yaml, *.yml, *.toml, *.ini,
 *     *.env.example) are directly editable under size/line limits.
 *   - Lockfiles and oversized config files are NEVER directly editable.
 *   - Small in-place edits (<= max_direct_edit_lines, default 20) to existing
 *     workspace files are allowed; creating brand-new code files, overwriting
 *     files via write_to_file/create_file, or deleting files still requires L2.
 *
 * Usage:
 *   node ./scripts/enforce_routing_hook.mjs --mode local
 *   node ./scripts/enforce_routing_hook.mjs --mode remote
 *
 * Emergency escape hatch: set OPENCODE_ROUTER_BYPASS=1 to temporarily allow.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_MAX_DIRECT_READ_LINES = 120;
const DEFAULT_MAX_DIRECT_EDIT_LINES = 20;
const DEFAULT_MAX_DIRECT_CONFIG_BYTES = 51200;
const DEFAULT_MAX_DIRECT_CONFIG_LINES = 500;
const DEFAULT_LOG_DIR = '/tmp/opencode-router-logs';

const EDIT_TOOLS = new Set([
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file',
  'create_file',
  'apply_patch',
  'delete_file',
]);

const IN_PLACE_EDIT_TOOLS = new Set([
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file',
  'apply_patch',
]);

const READ_TOOLS = new Set(['view_file', 'read_file']);

const SEARCH_TOOLS = new Set(['grep_search', 'find_by_name']);

const ALWAYS_ALLOWED_BASENAMES = new Set([
  'router-config.json',
  'plugin.json',
  'hooks.json',
]);

const ALWAYS_ALLOWED_EXTENSIONS = new Set(['.md']);

const LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'npm-shrinkwrap.json',
  'shrinkwrap.json',
  'go.sum',
  'cargo.lock',
  'gemfile.lock',
  'pipfile.lock',
  'pdm.lock',
  'deno.lock',
  'composer.lock',
  'poetry.lock',
  'bun.lock',
  'bun.lockb',
  'flake.lock',
  'uv.lock',
  '.terraform.lock.hcl',
]);

const LIGHTWEIGHT_CONFIG_EXTENSIONS = new Set([
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
]);

function expandHome(input) {
  const s = String(input ?? '');
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

function normalizePath(p, cwd) {
  if (typeof p !== 'string' || !p.trim()) return '';
  const expanded = expandHome(p.trim());
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(cwd || process.cwd(), expanded);
}

function isInsideDir(targetPath, dirPath) {
  if (!targetPath || !dirPath) return false;
  const rel = path.relative(path.resolve(dirPath), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function countLines(value) {
  if (value === undefined || value === null) return 0;
  const s = String(value);
  if (!s) return 0;
  return s.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

function firstDefined(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function formatModelLabel(section, fallbackModel, fallbackVariant) {
  const model = typeof section?.model === 'string' && section.model.trim() ? section.model.trim() : fallbackModel;
  const variant = typeof section?.variant === 'string' ? section.variant.trim() : fallbackVariant;
  if (!variant || model.includes('#')) return model;
  return `${model}#${variant}`;
}

export function isLockfile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const base = path.basename(filePath.trim()).toLowerCase();
  if (LOCKFILES.has(base)) return true;
  return base.endsWith('.lock') || base.endsWith('.lockb') || base.endsWith('.lock.hcl');
}

export function isLightweightConfigFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const base = path.basename(filePath.trim()).toLowerCase();
  if (isLockfile(base)) return false;
  if (base.endsWith('.env.example')) return true;
  const ext = path.extname(base);
  return LIGHTWEIGHT_CONFIG_EXTENSIONS.has(ext);
}

function extractPatchText(input) {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return '';
  const raw = firstDefined(input, [
    'patch',
    'Patch',
    'patchText',
    'patch_text',
    'input',
    'Input',
    'diff',
    'Diff',
  ]);
  return typeof raw === 'string' ? raw : '';
}

function normalizePatchTarget(raw) {
  let p = String(raw ?? '').trim();
  if (!p) return '';
  // Strip trailing timestamps from unified diff headers.
  p = p.split('\t')[0].trim();
  if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
    p = p.slice(1, -1);
  }
  if (p === '/dev/null') return '';
  if (p.startsWith('b/') || p.startsWith('a/')) p = p.slice(2);
  return p;
}

/**
 * Parse an apply_patch / unified diff payload into structured metadata.
 * Pure function exported for unit testing.
 */
export function extractPatchInfo(input) {
  const text = extractPatchText(input);
  const addedFiles = [];
  const updatedFiles = [];
  const deletedFiles = [];
  const targetSet = new Set();
  const addTarget = (raw, action) => {
    const p = normalizePatchTarget(raw);
    if (!p) return '';
    if (!targetSet.has(p)) targetSet.add(p);
    return p;
  };
  let addedLines = 0;
  let removedLines = 0;
  let pendingOldPath = '';

  if (text) {
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const starMatch = line.match(/^\*\*\* (Add|Update|Delete) File:\s*(.+?)\s*$/);
      if (starMatch) {
        const action = starMatch[1].toLowerCase();
        const p = addTarget(starMatch[2], action);
        if (p) {
          if (action === 'add' && !addedFiles.includes(p)) addedFiles.push(p);
          else if (action === 'update' && !updatedFiles.includes(p)) updatedFiles.push(p);
          else if (action === 'delete' && !deletedFiles.includes(p)) deletedFiles.push(p);
        }
        pendingOldPath = '';
        continue;
      }
      if (line.startsWith('--- a/')) {
        pendingOldPath = normalizePatchTarget(line.slice(4));
        continue;
      }
      if (line.startsWith('+++ b/')) {
        const p = addTarget(line.slice(4), 'update');
        if (p && !updatedFiles.includes(p)) updatedFiles.push(p);
        pendingOldPath = '';
        continue;
      }
      if (line.startsWith('+++ /dev/null')) {
        if (pendingOldPath) {
          const p = addTarget(pendingOldPath, 'delete');
          if (p && !deletedFiles.includes(p)) deletedFiles.push(p);
        }
        pendingOldPath = '';
        continue;
      }
      if (line.startsWith('+') && !line.startsWith('+++')) {
        addedLines += 1;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removedLines += 1;
      }
    }
  }

  const targets = Array.from(targetSet);
  const changedLines = addedLines + removedLines;
  return {
    text,
    targets,
    files: targets,
    targetFiles: targets,
    paths: targets,
    fileCount: targets.length,
    addedFiles,
    updatedFiles,
    deletedFiles,
    addFiles: addedFiles,
    deleteFiles: deletedFiles,
    hasAdd: addedFiles.length > 0,
    hasDelete: deletedFiles.length > 0,
    addedLines,
    removedLines,
    additions: addedLines,
    deletions: removedLines,
    changedLines,
    totalChangedLines: changedLines,
  };
}

function estimateInPlaceLines(args) {
  const targetContent = firstDefined(args, [
    'TargetContent',
    'target_content',
    'targetContent',
    'old_string',
    'oldText',
  ]);
  const replacementContent = firstDefined(args, [
    'ReplacementContent',
    'replacement_content',
    'replacementContent',
    'new_string',
    'newText',
  ]);
  if (targetContent !== undefined || replacementContent !== undefined) {
    return Math.max(countLines(targetContent), countLines(replacementContent));
  }
  const startLine = Number(firstDefined(args, ['StartLine', 'start_line', 'startLine']));
  const endLine = Number(firstDefined(args, ['EndLine', 'end_line', 'endLine']));
  if (Number.isFinite(startLine) && Number.isFinite(endLine) && startLine >= 1 && endLine >= startLine) {
    return endLine - startLine + 1;
  }
  return null;
}

/**
 * Estimate the number of changed/affected lines for an edit tool.
 * Returns null when the estimate cannot be determined safely.
 */
export function estimateEditLines(toolName, maybeArgs = {}) {
  let tool = toolName;
  let args = maybeArgs;
  if (tool && typeof tool === 'object') {
    args = tool;
    tool = firstDefined(args, ['toolName', 'tool_name', 'name', 'tool']) || '';
  }
  const name = String(tool || '').trim().toLowerCase();
  if (!args || typeof args !== 'object') return null;

  if (name === 'replace_file_content') {
    const hasTarget =
      firstDefined(args, ['TargetContent', 'target_content', 'targetContent']) !== undefined;
    const hasReplacement =
      firstDefined(args, ['ReplacementContent', 'replacement_content', 'replacementContent']) !== undefined;
    if (hasTarget || hasReplacement) {
      return Math.max(
        countLines(firstDefined(args, ['TargetContent', 'target_content', 'targetContent'])),
        countLines(firstDefined(args, ['ReplacementContent', 'replacement_content', 'replacementContent'])),
      );
    }
    const startLine = Number(firstDefined(args, ['StartLine', 'start_line', 'startLine']));
    const endLine = Number(firstDefined(args, ['EndLine', 'end_line', 'endLine']));
    if (Number.isFinite(startLine) && Number.isFinite(endLine) && startLine >= 1 && endLine >= startLine) {
      return endLine - startLine + 1;
    }
    return null;
  }

  if (name === 'multi_replace_file_content') {
    const chunks = firstDefined(args, [
      'ReplacementChunks',
      'replacement_chunks',
      'replacementChunks',
      'chunks',
      'edits',
    ]);
    if (!Array.isArray(chunks) || chunks.length === 0) return null;
    let total = 0;
    for (const chunk of chunks) {
      if (!chunk || typeof chunk !== 'object') return null;
      const lines = estimateInPlaceLines(chunk);
      if (lines === null || !Number.isFinite(lines)) return null;
      total += lines;
    }
    return total;
  }

  if (name === 'edit_file') {
    const oldValue = firstDefined(args, [
      'old_string',
      'oldText',
      'old_str',
      'oldString',
      'target',
      'TargetContent',
      'target_content',
      'old_content',
    ]);
    const newValue = firstDefined(args, [
      'new_string',
      'newText',
      'new_str',
      'newString',
      'replacement',
      'ReplacementContent',
      'replacement_content',
      'new_content',
    ]);
    if (oldValue === undefined && newValue === undefined) return null;
    return Math.max(countLines(oldValue), countLines(newValue));
  }

  if (name === 'apply_patch') {
    const text = extractPatchText(args);
    if (!text) return null;
    return extractPatchInfo(args).changedLines;
  }

  return null;
}

function loadPolicyConfig(configPath) {
  const candidates = [];
  if (configPath) candidates.push(configPath);
  if (process.env.OPENCODE_ROUTER_CONFIG) candidates.push(process.env.OPENCODE_ROUTER_CONFIG);
  candidates.push(path.resolve(__dirname, '..', 'router-config.json'));

  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(expandHome(candidate));
      if (!fs.existsSync(resolved)) continue;
      const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      const rp = parsed?.routing_policy && typeof parsed.routing_policy === 'object' ? parsed.routing_policy : {};
      const hookPolicy =
        parsed?.hooks && typeof parsed.hooks === 'object' && parsed.hooks.policy && typeof parsed.hooks.policy === 'object'
          ? parsed.hooks.policy
          : {};
      const dash = parsed?.dashboard && typeof parsed.dashboard === 'object' ? parsed.dashboard : {};
      const exploreSection = parsed?.explore && typeof parsed.explore === 'object' ? parsed.explore : {};
      const coderSection = parsed?.coder && typeof parsed.coder === 'object' ? parsed.coder : {};
      const swarmSection = parsed?.swarm && typeof parsed.swarm === 'object' ? parsed.swarm : {};
      const firstChainEntry = (section, key) =>
        Array.isArray(section?.[key]) && section[key].length > 0 && section[key][0] && typeof section[key][0] === 'object'
          ? section[key][0]
          : null;
      const swarmProfileName =
        typeof swarmSection.default_profile === 'string' && swarmSection.default_profile.trim()
          ? swarmSection.default_profile.trim() === 'worker_light'
            ? 'coder'
            : swarmSection.default_profile.trim()
          : 'coder';
      const swarmProfiles = swarmSection.profiles && typeof swarmSection.profiles === 'object' ? swarmSection.profiles : {};
      const swarmDefaultProfile =
        swarmProfiles[swarmProfileName] && typeof swarmProfiles[swarmProfileName] === 'object'
          ? swarmProfiles[swarmProfileName]
          : swarmProfiles.coder && typeof swarmProfiles.coder === 'object'
            ? swarmProfiles.coder
            : {};
      const exploreMultiEntry = firstChainEntry(exploreSection, 'multi_chain');
      const coderMultiEntry = firstChainEntry(coderSection, 'multi_chain');
      return {
        mandatory_delegation: rp.mandatory_delegation !== false,
        max_direct_read_lines: positiveInt(
          rp.max_direct_read_lines ?? hookPolicy.max_direct_read_lines ?? parsed?.max_direct_read_lines,
          DEFAULT_MAX_DIRECT_READ_LINES,
        ),
        max_direct_edit_lines: positiveInt(
          rp.max_direct_edit_lines ??
            hookPolicy.max_direct_edit_lines ??
            parsed?.max_direct_edit_lines,
          DEFAULT_MAX_DIRECT_EDIT_LINES,
        ),
        max_direct_config_bytes: positiveInt(
          rp.max_direct_config_bytes ??
            hookPolicy.max_direct_config_bytes ??
            parsed?.max_direct_config_bytes,
          DEFAULT_MAX_DIRECT_CONFIG_BYTES,
        ),
        max_direct_config_lines: positiveInt(
          rp.max_direct_config_lines ??
            hookPolicy.max_direct_config_lines ??
            parsed?.max_direct_config_lines,
          DEFAULT_MAX_DIRECT_CONFIG_LINES,
        ),
        log_dir: expandHome(parsed?.log_dir || DEFAULT_LOG_DIR),
        explore_model: formatModelLabel(exploreSection, 'opencode/hy4-flash-free', 'high'),
        coder_model: formatModelLabel(coderSection, 'opencode/deepseek-v4.1-flash-free', 'high'),
        explore_multi_model: exploreMultiEntry
          ? formatModelLabel(exploreMultiEntry, 'opencode-go/hy4-flash', 'high')
          : 'opencode-go/hy4-flash#high',
        coder_multi_model: coderMultiEntry
          ? formatModelLabel(coderMultiEntry, 'opencode-go/deepseek-v4.1-flash', 'high')
          : 'opencode-go/deepseek-v4.1-flash#high',
        swarm_model: formatModelLabel(swarmDefaultProfile, 'opencode-go/deepseek-v4.1-flash', 'high'),
        dashboard: {
          enabled: dash.enabled !== false,
          host: typeof dash.host === 'string' && dash.host.trim() ? dash.host.trim() : '127.0.0.1',
          port: Number.isFinite(Number(dash.port)) && Number(dash.port) > 0 ? Math.floor(Number(dash.port)) : 4098,
        },
      };
    } catch {
      // ignore unreadable/malformed config and fall through to safe defaults
    }
  }

  return {
    mandatory_delegation: true,
    max_direct_read_lines: DEFAULT_MAX_DIRECT_READ_LINES,
    max_direct_edit_lines: DEFAULT_MAX_DIRECT_EDIT_LINES,
    max_direct_config_bytes: DEFAULT_MAX_DIRECT_CONFIG_BYTES,
    max_direct_config_lines: DEFAULT_MAX_DIRECT_CONFIG_LINES,
    log_dir: DEFAULT_LOG_DIR,
    explore_model: 'opencode/hy4-flash-free#high',
    coder_model: 'opencode/deepseek-v4.1-flash-free#high',
    explore_multi_model: 'opencode-go/hy4-flash#high',
    coder_multi_model: 'opencode-go/deepseek-v4.1-flash#high',
    swarm_model: 'opencode-go/deepseek-v4.1-flash#high',
    dashboard: { enabled: true, host: '127.0.0.1', port: 4098 },
  };
}

function extractTargetPath(args, cwd) {
  if (!args || typeof args !== 'object') return '';
  const raw =
    args.TargetFile ??
    args.TargetFileAbsolutePath ??
    args.AbsolutePath ??
    args.AbsoluteFilePath ??
    args.file_path ??
    args.filePath ??
    args.target_file ??
    args.targetFile ??
    args.target_path ??
    args.path ??
    args.Path ??
    args.filepath ??
    args.file ??
    args.Path ??
    '';
  return normalizePath(raw, cwd);
}

function isSpecOrTempFile(targetPath) {
  if (!targetPath) return false;
  const base = path.basename(targetPath).toLowerCase();
  if (base === '.spec.md' || base.endsWith('.spec.md') || base.startsWith('opencode-router-spec')) {
    return true;
  }
  return false;
}

function isAlwaysAllowedPath(targetPath, payload, policy, isEdit) {
  if (!targetPath) return false;
  const artifactRaw =
    payload?.artifactDirectoryPath ?? payload?.artifact_directory_path ?? payload?.artifactDir ?? '';
  const artifactDir = artifactRaw ? normalizePath(artifactRaw) : '';
  if (artifactDir && isInsideDir(targetPath, artifactDir)) return true;
  if (policy.log_dir && isInsideDir(targetPath, policy.log_dir)) return true;
  // Allow Antigravity internal brain/artifact paths even if artifactDirectoryPath wasn't passed
  if (targetPath.includes(`${path.sep}.gemini${path.sep}`)) return true;
  if (isSpecOrTempFile(targetPath)) return true;

  const base = path.basename(targetPath).toLowerCase();
  const ext = path.extname(base);
  if (ALWAYS_ALLOWED_EXTENSIONS.has(ext) || base.endsWith('.md')) return true;
  if (!isEdit && ALWAYS_ALLOWED_BASENAMES.has(base)) return true;
  if (isEdit && base === 'router-config.json') return true;
  return false;
}

function formatGuidance(mode, action) {
  if (mode === 'remote') {
    if (action === 'edit') {
      return 'opencode-router implement --spec "<spec>" --allowed-file <path> --verify "<cmd>" --workspace "$PWD"';
    }
    return 'opencode-router explore --question "<question>" --workspace "$PWD"';
  }
  if (action === 'edit') {
    return 'route_implement (with spec, allowed_files, verify_command)';
  }
  return 'route_explore (with focused question and target_paths)';
}

function isExistingRegularFile(targetPath) {
  try {
    return fs.existsSync(targetPath) && fs.statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function extractIncomingContent(args, toolName) {
  if (!args || typeof args !== 'object') return [];
  const contents = [];
  const push = (v) => {
    if (typeof v === 'string') contents.push(v);
  };
  if (toolName === 'write_to_file' || toolName === 'create_file') {
    push(
      firstDefined(args, [
        'Content',
        'content',
        'CodeContent',
        'code_content',
        'codeContent',
        'file_content',
        'fileContent',
        'new_content',
        'newContent',
        'text',
        'Text',
      ]),
    );
  } else if (toolName === 'replace_file_content') {
    push(firstDefined(args, ['ReplacementContent', 'replacement_content', 'replacementContent']));
  } else if (toolName === 'multi_replace_file_content') {
    const chunks = firstDefined(args, [
      'ReplacementChunks',
      'replacement_chunks',
      'replacementChunks',
      'chunks',
      'edits',
    ]);
    if (Array.isArray(chunks)) {
      for (const chunk of chunks) {
        if (chunk && typeof chunk === 'object') {
          push(firstDefined(chunk, ['ReplacementContent', 'replacement_content', 'replacementContent']));
        }
      }
    }
  } else if (toolName === 'edit_file') {
    push(
      firstDefined(args, [
        'new_string',
        'newText',
        'new_str',
        'newString',
        'replacement',
        'ReplacementContent',
        'replacement_content',
        'new_content',
      ]),
    );
  }
  return contents;
}

function checkLightweightConfigConstraints(targetPath, args, toolName, limits) {
  const maxBytes = limits.maxBytes;
  const maxLines = limits.maxLines;
  const exists = fs.existsSync(targetPath);
  if (exists) {
    if (!isExistingRegularFile(targetPath)) {
      return `Lightweight config target is not a regular file`;
    }
    try {
      const stat = fs.statSync(targetPath);
      if (stat.size > maxBytes) {
        return `existing config is ${stat.size} bytes (> ${maxBytes} bytes limit)`;
      }
      const text = fs.readFileSync(targetPath, 'utf8');
      const lines = countLines(text);
      if (lines > maxLines) {
        return `existing config has ${lines} lines (> ${maxLines} lines limit)`;
      }
    } catch {
      return 'unable to inspect existing config file safely';
    }
  } else if (toolName !== 'write_to_file' && toolName !== 'create_file') {
    return 'target config file does not exist on disk';
  }

  const incoming = extractIncomingContent(args, toolName);
  for (const content of incoming) {
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > maxBytes) {
      return `incoming content is ${bytes} bytes (> ${maxBytes} bytes limit)`;
    }
    const lines = countLines(content);
    if (lines > maxLines) {
      return `incoming content has ${lines} lines (> ${maxLines} lines limit)`;
    }
  }
  return null;
}

function deny(reason) {
  return { decision: 'deny', reason };
}

/**
 * Pure evaluation function for Antigravity hook payloads.
 * Exported for unit testing.
 */
export function evaluateHookPayload(payload = {}, options = {}) {
  const mode = options.mode === 'remote' ? 'remote' : 'local';
  const env = options.env || process.env;
  const policy = options.policy || loadPolicyConfig(options.configPath);
  const rawEventName = String(
    payload?.hookEventName || payload?.hook_event_name || options.eventName || '',
  ).trim();
  const eventKey = rawEventName.replace(/[_\-\s]/g, '').toLowerCase();
  const eventName =
    eventKey === 'sessionstart'
      ? 'SessionStart'
      : eventKey === 'pretooluse'
        ? 'PreToolUse'
        : rawEventName;

  if (env?.OPENCODE_ROUTER_BYPASS === '1' || policy.mandatory_delegation === false) {
    if (eventName === 'PreToolUse') return { decision: 'allow' };
    return {};
  }

  if (eventName === 'SessionStart') {
    const exploreModel = policy.explore_model || 'opencode/hy4-flash-free#high';
    const coderModel = policy.coder_model || 'opencode/deepseek-v4.1-flash-free#high';
    const exploreMultiModel = policy.explore_multi_model || 'opencode-go/hy4-flash#high';
    const coderMultiModel = policy.coder_multi_model || 'opencode-go/deepseek-v4.1-flash#high';
    const swarmModel = policy.swarm_model || 'opencode-go/deepseek-v4.1-flash#high';
    const briefRule = `- [Pre-dispatch brief required] Before dispatching subagent(s), you MUST send one short line to the user EVERY TIME — even in long conversations — stating the subagent count and expected model/tier. Concurrency routing: L1 single=${exploreModel} / multi=${exploreMultiModel}; L2 single=${coderModel} / multi=${coderMultiModel}; Swarm=${swarmModel}.`;
    const msg =
      mode === 'remote'
        ? [
            '[opencode-router MANDATORY POLICY]',
            'Hierarchical routing delegation is ENFORCED in this workspace.',
            '- All codebase exploration / broad reading MUST use: opencode-router explore',
            '- All workspace file edits MUST use: opencode-router implement',
            '- All test/build verification MUST use: opencode-router verify (or --verify in implement)',
            briefRule,
            'Direct workspace edits and broad reads in L0 will be blocked by PreToolUse hook.',
          ].join('\n')
        : [
            '[opencode-router MANDATORY POLICY]',
            'Hierarchical routing delegation is ENFORCED in this workspace.',
            '- All codebase exploration / broad reading MUST use MCP tool: route_explore',
            '- All workspace file edits MUST use MCP tool: route_implement',
            '- All test/build verification MUST use MCP tool: route_verify (or verify_command in route_implement)',
            briefRule,
            policy.dashboard?.enabled
              ? `- Live delegation topology & task dashboard: http://${policy.dashboard.host}:${policy.dashboard.port} (or call router_dashboard)`
              : '',
            'Direct workspace edits and broad reads in L0 will be blocked by PreToolUse hook.',
          ]
            .filter(Boolean)
            .join('\n');

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: msg,
          },
        },
      ],
    };
  }

  if (eventName === 'PreToolUse') {
    const toolCall = payload?.toolCall && typeof payload.toolCall === 'object' ? payload.toolCall : null;
    const toolName = String(
      toolCall?.name ?? payload?.tool_name ?? payload?.toolName ?? payload?.name ?? '',
    )
      .trim()
      .toLowerCase();
    let args =
      toolCall?.args ??
      payload?.tool_input ??
      payload?.toolInput ??
      payload?.arguments ??
      payload?.args ??
      {};
    if (typeof args === 'string') {
      args = toolName === 'apply_patch' ? { patch: args } : {};
    }
    if (!args || typeof args !== 'object') args = {};
    const cwd =
      payload?.cwd ||
      payload?.workspace_dir ||
      (Array.isArray(payload?.workspacePaths) ? payload.workspacePaths[0] : '') ||
      (Array.isArray(payload?.workspace_paths) ? payload.workspace_paths[0] : '') ||
      process.cwd();
    const maxDirectEditLines = positiveInt(
      policy.max_direct_edit_lines,
      DEFAULT_MAX_DIRECT_EDIT_LINES,
    );
    const maxDirectConfigBytes = positiveInt(
      policy.max_direct_config_bytes,
      DEFAULT_MAX_DIRECT_CONFIG_BYTES,
    );
    const maxDirectConfigLines = positiveInt(
      policy.max_direct_config_lines,
      DEFAULT_MAX_DIRECT_CONFIG_LINES,
    );
    const configLimits = {
      maxBytes: maxDirectConfigBytes,
      maxLines: maxDirectConfigLines,
    };

    // 1. Direct file modifications (strictly blocked except exemptions + moderate relaxation)
    if (EDIT_TOOLS.has(toolName)) {
      // 1a. apply_patch: parse patch metadata first (args may not carry a TargetFile)
      if (toolName === 'apply_patch') {
        const info = extractPatchInfo(args);
        const resolvedTargets = info.targets.map((t) => normalizePath(t, cwd)).filter(Boolean);
        if (resolvedTargets.length > 0 && resolvedTargets.every((t) => isAlwaysAllowedPath(t, payload, policy, true))) {
          return { decision: 'allow' };
        }
        if (info.targets.length === 0) {
          return deny(
            `MANDATORY ROUTING POLICY: apply_patch target could not be identified safely. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        if (info.hasAdd || info.hasDelete) {
          return deny(
            `MANDATORY ROUTING POLICY: apply_patch adding or deleting files is blocked in L0. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        if (info.fileCount > 1) {
          return deny(
            `MANDATORY ROUTING POLICY: apply_patch touching ${info.fileCount} files is blocked in L0. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        const targetPath = resolvedTargets[0] || '';
        if (!targetPath) {
          return deny(
            `MANDATORY ROUTING POLICY: apply_patch target could not be resolved. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        if (isLockfile(targetPath)) {
          return deny(
            `MANDATORY ROUTING POLICY: Lockfile modification (${path.basename(targetPath)}) is blocked in L0. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        if (isLightweightConfigFile(targetPath)) {
          const configError = checkLightweightConfigConstraints(targetPath, args, toolName, configLimits);
          if (configError) {
            return deny(
              `MANDATORY ROUTING POLICY: Lightweight config (${targetPath}) change blocked: ${configError}. Delegate via ${formatGuidance(mode, 'edit')}.`,
            );
          }
          if (info.changedLines > maxDirectConfigLines) {
            return deny(
              `MANDATORY ROUTING POLICY: Lightweight config patch (${info.changedLines} changed lines) exceeds max_direct_config_lines (${maxDirectConfigLines}). Delegate via ${formatGuidance(mode, 'edit')}.`,
            );
          }
          return { decision: 'allow' };
        }
        if (!isExistingRegularFile(targetPath)) {
          return deny(
            `MANDATORY ROUTING POLICY: apply_patch target (${targetPath}) must already exist as a regular file for direct small edits. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        if (info.changedLines > maxDirectEditLines) {
          return deny(
            `MANDATORY ROUTING POLICY: apply_patch changes ${info.changedLines} lines (> ${maxDirectEditLines} max_direct_edit_lines). Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        return { decision: 'allow' };
      }

      const targetPath = extractTargetPath(args, cwd);
      if (isAlwaysAllowedPath(targetPath, payload, policy, true)) {
        return { decision: 'allow' };
      }
      if (!targetPath) {
        return deny(
          `MANDATORY ROUTING POLICY: Direct file modification (${toolName}) target could not be identified. Delegate via ${formatGuidance(mode, 'edit')}.`,
        );
      }
      if (isLockfile(targetPath)) {
        return deny(
          `MANDATORY ROUTING POLICY: Lockfile modification (${path.basename(targetPath)}) is blocked in L0. Delegate via ${formatGuidance(mode, 'edit')}.`,
        );
      }

      // 1b. Lightweight config files allowed under size/line limits
      if (isLightweightConfigFile(targetPath)) {
        if (toolName === 'delete_file') {
          return deny(
            `MANDATORY ROUTING POLICY: Deleting config file (${targetPath}) is blocked in L0. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        const configError = checkLightweightConfigConstraints(targetPath, args, toolName, configLimits);
        if (configError) {
          return deny(
            `MANDATORY ROUTING POLICY: Lightweight config (${targetPath}) change blocked: ${configError}. Delegate via ${formatGuidance(mode, 'edit')}.`,
          );
        }
        return { decision: 'allow' };
      }

      // 1c. Small edits (<= max_direct_edit_lines) to existing regular files, in-place tools only
      if (!IN_PLACE_EDIT_TOOLS.has(toolName)) {
        return deny(
          `MANDATORY ROUTING POLICY: Direct ${toolName} on (${targetPath}) is blocked in L0 (new/overwritten/deleted code files must delegate). Use ${formatGuidance(mode, 'edit')}.`,
        );
      }
      if (!isExistingRegularFile(targetPath)) {
        return deny(
          `MANDATORY ROUTING POLICY: Direct edit target (${targetPath}) must already exist as a regular file. Delegate via ${formatGuidance(mode, 'edit')}.`,
        );
      }
      const estimatedLines = estimateEditLines(toolName, args);
      if (estimatedLines === null || !Number.isFinite(estimatedLines)) {
        return deny(
          `MANDATORY ROUTING POLICY: Could not safely estimate edit size for (${targetPath}). Delegate via ${formatGuidance(mode, 'edit')}.`,
        );
      }
      if (estimatedLines > maxDirectEditLines) {
        return deny(
          `MANDATORY ROUTING POLICY: Direct edit to (${targetPath}) is ${estimatedLines} lines (> ${maxDirectEditLines} max_direct_edit_lines). Delegate via ${formatGuidance(mode, 'edit')}.`,
        );
      }
      return { decision: 'allow' };
    }

    // 2. Broad direct file reading is blocked in L0; narrow targeted line ranges (<= max_direct_read_lines) are allowed
    if (READ_TOOLS.has(toolName)) {
      const targetPath = extractTargetPath(args, cwd);
      if (isAlwaysAllowedPath(targetPath, payload, policy, false)) {
        return { decision: 'allow' };
      }
      const startLine = Number(
        firstDefined(args, ['StartLine', 'start_line', 'startLine']),
      );
      const endLine = Number(firstDefined(args, ['EndLine', 'end_line', 'endLine']));
      const maxLines = positiveInt(policy.max_direct_read_lines, DEFAULT_MAX_DIRECT_READ_LINES);
      if (
        Number.isFinite(startLine) &&
        Number.isFinite(endLine) &&
        startLine >= 1 &&
        endLine >= startLine &&
        endLine - startLine + 1 <= maxLines
      ) {
        return { decision: 'allow' };
      }
      const displayTarget = targetPath || '(workspace file)';
      return {
        decision: 'deny',
        reason: `MANDATORY ROUTING POLICY: Broad direct file read (${displayTarget}) is blocked in L0. Delegate exploration via ${formatGuidance(mode, 'explore')} first, or inspect only a targeted line range (<= ${maxLines} lines) / log_path.`,
      };
    }

    // 3. Broad workspace searches are blocked in L0 -> route to L1 explore
    if (SEARCH_TOOLS.has(toolName)) {
      return {
        decision: 'deny',
        reason: `MANDATORY ROUTING POLICY: Direct workspace search (${toolName}) is blocked in L0. Delegate codebase exploration via ${formatGuidance(mode, 'explore')}.`,
      };
    }

    return { decision: 'allow' };
  }

  return {};
}

function parseArgs(argv) {
  let mode = 'local';
  let configPath;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      mode = argv[++i];
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length);
    } else if (arg === '--config' && argv[i + 1]) {
      configPath = argv[++i];
    } else if (arg.startsWith('--config=')) {
      configPath = arg.slice('--config='.length);
    }
  }
  return { mode: mode === 'remote' ? 'remote' : 'local', configPath };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(entry) === __filename;
  }
}

if (isMainModule()) {
  const { mode, configPath } = parseArgs(process.argv.slice(2));
  readStdin()
    .then((raw) => {
      let payload = {};
      if (raw && raw.trim()) {
        try {
          payload = JSON.parse(raw);
        } catch {
          payload = {};
        }
      }
      const result = evaluateHookPayload(payload, { mode, configPath });
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch(() => {
      // Fail open on unexpected runtime errors
      process.stdout.write('{}\n');
    });
}
