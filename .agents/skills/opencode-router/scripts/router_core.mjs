/**
 * opencode-router core
 *
 * Zero-dependency Node.js ESM module powering the 4-tier hierarchical router:
 *   L1 explore  -> opencode-go/hy4-flash#none     (read-only, reasoning stripped)
 *   L2 coder    -> opencode-go/deepseek-v4.1-flash#high
 *   Fallback 1  -> opencode/deepseek-v4.1-flash-free#high
 *   Fallback 2  -> opencode/hy4-flash-free#high
 *
 * All child output is parsed from `opencode run --format json` NDJSON events.
 * Thinking / reasoning content is strictly stripped from tool output while the
 * full raw stdout/stderr is preserved in a per-call log file.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStateStore, generateTaskId, resolveTierNodeId } from './router_state.mjs';
import {
  BLACKBOARD_TYPES,
  DEFAULT_BLACKBOARD,
  createBlackboardStore,
  generateScopeId,
  summarizeBlackboard,
  buildBlackboardPromptSection,
  extractBlackboardEntriesFromText,
  detectContractConflicts,
} from './router_blackboard.mjs';
import {
  DEFAULT_WORKFLOW,
  WORKFLOW_STAGE_KINDS,
  validateWorkflowPlan,
  executeWorkflow,
  loadWorkflowCheckpoint,
} from './router_workflow.mjs';

export { DEFAULT_WORKFLOW, DEFAULT_BLACKBOARD, BLACKBOARD_TYPES };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_CONFIG_PATH = path.join(PLUGIN_ROOT, 'router-config.json');
export const DEFAULT_MAX_OUTPUT_CHARS = 1800;
export const DEFAULT_LOG_DIR = '/tmp/opencode-router-logs';
export const DEFAULT_SERVER_URL = 'http://127.0.0.1:4096';
export const SERVER_PROBE_TIMEOUT_MS = 800;
export const SERVICE_STATUS_TIMEOUT_MS = 2000;
export const DEFAULT_EXPLORE = {
  model: 'opencode/hy4-flash-free',
  variant: 'medium',
  reasoning_effort: 'medium',
  timeout_sec: 300,
  max_context_hint: 983040,
  single_chain: [
    {
      name: 'explore_single_1_hy4_free',
      model: 'opencode/hy4-flash-free',
      variant: 'medium',
      reasoning_effort: 'medium',
      timeout_sec: 300,
      max_context_hint: 983040,
      free: true,
    },
    {
      name: 'explore_single_2_ds_free',
      model: 'opencode/deepseek-v4.1-flash-free',
      variant: 'low',
      reasoning_effort: 'low',
      timeout_sec: 300,
      max_context_hint: 200000,
      free: true,
    },
    {
      name: 'explore_single_3_hy4_paid',
      model: 'opencode-go/hy4-flash',
      variant: 'medium',
      reasoning_effort: 'medium',
      timeout_sec: 300,
      max_context_hint: 983040,
      free: false,
    },
    {
      name: 'explore_single_4_ds_paid',
      model: 'opencode-go/deepseek-v4.1-flash',
      variant: 'low',
      reasoning_effort: 'low',
      timeout_sec: 300,
      max_context_hint: 1000000,
      free: false,
    },
  ],
  multi_chain: [
    {
      name: 'explore_multi_1_hy4_paid',
      model: 'opencode-go/hy4-flash',
      variant: 'medium',
      reasoning_effort: 'medium',
      timeout_sec: 300,
      max_context_hint: 983040,
      free: false,
    },
    {
      name: 'explore_multi_2_ds_paid',
      model: 'opencode-go/deepseek-v4.1-flash',
      variant: 'low',
      reasoning_effort: 'low',
      timeout_sec: 300,
      max_context_hint: 1000000,
      free: false,
    },
  ],
};
export const DEFAULT_CODER = {
  model: 'opencode/deepseek-v4.1-flash-free',
  variant: 'high',
  reasoning_effort: 'high',
  timeout_sec: 600,
  progress_check_mode: 'ndjson',
  progress_check_model: 'opencode-go/hy4-flash#low',
  progress_check_timeout_sec: 30,
  max_context_hint: 200000,
  max_fix_rounds: 2,
  single_chain: [
    {
      name: 'coder_single_1_ds_free',
      model: 'opencode/deepseek-v4.1-flash-free',
      variant: 'high',
      reasoning_effort: 'high',
      timeout_sec: 600,
      max_context_hint: 200000,
      free: true,
    },
    {
      name: 'coder_single_2_ds_paid',
      model: 'opencode-go/deepseek-v4.1-flash',
      variant: 'high',
      reasoning_effort: 'high',
      timeout_sec: 600,
      max_context_hint: 1000000,
      free: false,
    },
  ],
  multi_chain: [
    {
      name: 'coder_multi_1_ds_paid',
      model: 'opencode-go/deepseek-v4.1-flash',
      variant: 'high',
      reasoning_effort: 'high',
      timeout_sec: 600,
      max_context_hint: 1000000,
      free: false,
    },
    {
      name: 'coder_multi_2_glm_paid',
      model: 'opencode-go/glm-5.3-flash',
      variant: 'high',
      reasoning_effort: 'high',
      timeout_sec: 600,
      max_context_hint: 1000000,
      free: false,
    },
  ],
};
export const DEFAULT_CODER_FAST = {
  model: 'opencode/deepseek-v4.1-flash-free#low',
  timeout_sec: 180,
  max_fix_rounds: 2,
  single_chain: [
    {
      name: 'coder_fast_single_1_ds_free',
      model: 'opencode/deepseek-v4.1-flash-free#low',
      timeout_sec: 180,
    },
    {
      name: 'coder_fast_single_2_ds_paid',
      model: 'opencode-go/deepseek-v4.1-flash#low',
      timeout_sec: 180,
    },
  ],
  multi_chain: [
    {
      name: 'coder_fast_multi_1_ds_paid',
      model: 'opencode-go/deepseek-v4.1-flash#low',
      timeout_sec: 180,
    },
    {
      name: 'coder_fast_multi_2_glm_paid',
      model: 'opencode-go/glm-5.3-flash#low',
      timeout_sec: 180,
    },
  ],
};
export const DEFAULT_VERIFY = {
  timeout_sec: 300,
};
export const DEFAULT_CONCURRENCY = {
  max_parallel_tasks: 4,
  max_parallel_writes: 2,
  write_queue_timeout_sec: 15,
};
export const DEFAULT_SYNC_DEADLINE_SEC = 150;
export const DEFAULT_AUTO_BACKGROUND_ON_SYNC_DEADLINE = true;
export const DEFAULT_CONFIG = {
  sync_deadline_sec: DEFAULT_SYNC_DEADLINE_SEC,
  auto_background_on_sync_deadline: DEFAULT_AUTO_BACKGROUND_ON_SYNC_DEADLINE,
};
export const DEFAULT_IDLE_TIMEOUT_SEC = 60;
export const DEFAULT_PREFER_PAID = false;
export const DEFAULT_FREE_TIER_COOLDOWN_SEC = 1800;
export const DEFAULT_FREE_TIER_GO_ACTIVE_COOLDOWN_SEC = 7200;
export const DEFAULT_CONVERSATION_PAID_TTL_SEC = 86400;
export const DEFAULT_VARIANT_UNAVAILABLE_TTL_SEC = 1800;
export const DEFAULT_WARM_SERVER = {
  enabled: true,
  auto_start: true,
  host: '127.0.0.1',
  port: 4099,
  startup_timeout_ms: 4000,
};
export const DEFAULT_SWARM = {
  default_profile: 'coder',
  max_concurrency: 4,
  profiles: {
    coder: {
      model: 'opencode-go/deepseek-v4.1-flash',
      variant: 'high',
      reasoning_effort: 'high',
      timeout_sec: 600,
      max_context_hint: 1000000,
    },
    explore: {
      model: 'opencode-go/hy4-flash',
      variant: 'high',
      reasoning_effort: 'high',
      timeout_sec: 300,
      max_context_hint: 983040,
    },
  },
};
export const DEFAULT_CRITIC = {
  model: 'opencode-go/glm-5.3',
  variant: 'max',
  reasoning_effort: 'max',
  timeout_sec: 600,
  max_context_hint: 200000,
  multimodal: {
    name: 'critic_multimodal_kimi',
    model: 'opencode-go/kimi-k3.1-pro',
    variant: 'high',
    reasoning_effort: 'high',
    timeout_sec: 600,
    max_context_hint: 262144,
  },
  fallback: [
    {
      name: 'critic_fallback_kimi',
      model: 'opencode-go/kimi-k3.1-pro',
      variant: 'high',
      reasoning_effort: 'high',
      timeout_sec: 600,
      max_context_hint: 262144,
    },
  ],
};
export const DEFAULT_REVIEW_SCOUT = {
  enabled: true,
  model: 'opencode/muse-ember-1.1-free',
  variant: '',
  reasoning_effort: '',
  timeout_sec: 180,
  max_context_hint: 1048576,
  auto_trigger_diff_chars: 4000,
  auto_trigger_content_chars: 3000,
  auto_trigger_min_files: 3,
  single_chain: [
    {
      name: 'review_scout_single_1_free',
      model: 'opencode/muse-ember-1.1-free',
      variant: '',
      reasoning_effort: '',
      timeout_sec: 180,
      max_context_hint: 1048576,
      free: true,
    },
    {
      name: 'review_scout_single_2_paid',
      model: 'opencode-go/muse-ember-1.1',
      variant: '',
      reasoning_effort: '',
      timeout_sec: 180,
      max_context_hint: 1048576,
      free: false,
    },
  ],
  multi_chain: [
    {
      name: 'review_scout_multi_1_paid',
      model: 'opencode-go/muse-ember-1.1',
      variant: '',
      reasoning_effort: '',
      timeout_sec: 180,
      max_context_hint: 1048576,
      free: false,
    },
  ],
  fallback: [
    {
      name: 'review_scout_fallback_paid',
      model: 'opencode-go/muse-ember-1.1',
      variant: '',
      reasoning_effort: '',
      timeout_sec: 180,
      max_context_hint: 1048576,
    },
  ],
};
export const DEFAULT_ROUTING_POLICY = {
  mandatory_delegation: true,
  max_direct_read_lines: 120,
};
export const DEFAULT_DASHBOARD = {
  enabled: true,
  host: '127.0.0.1',
  port: 4098,
  auto_start: true,
};

// ---------------------------------------------------------------------------
// Async Semaphore (bounded concurrency)
// ---------------------------------------------------------------------------

export class SemaphoreTimeoutError extends Error {
  constructor(message, { holders = [], active = 0, limit = 0, pending = 0, waitedMs = 0 } = {}) {
    super(message || `Semaphore busy (${active}/${limit})`);
    this.name = 'SemaphoreTimeoutError';
    this.code = 'SEMAPHORE_BUSY';
    this.holders = Array.isArray(holders) ? holders : [];
    this.active = active;
    this.limit = limit;
    this.pending = pending;
    this.waitedMs = waitedMs;
  }
}

export class AbortError extends Error {
  constructor(message = 'The operation was aborted') {
    super(message);
    this.name = 'AbortError';
    this.code = 'ABORT_ERR';
  }
}

/**
 * Reads the Linux /proc/<pid>/stat field 22 (process start time) as a string.
 * Returns null on non-Linux platforms or when the process/stat file is unreadable.
 */
export function readProcStartTime(pid) {
  if (process.platform !== 'linux') return null;
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    const raw = fs.readFileSync(`/proc/${Math.floor(n)}/stat`, 'utf8');
    const closeIdx = raw.lastIndexOf(')');
    if (closeIdx < 0) return null;
    const rest = raw.slice(closeIdx + 1).trim();
    if (!rest) return null;
    const fields = rest.split(/\s+/);
    // fields[0] is field 3 (state); field 22 (starttime) is fields[19].
    const startTime = fields[19];
    return typeof startTime === 'string' && startTime ? startTime : null;
  } catch {
    return null;
  }
}

export function createSemaphore(initialLimit = 4) {
  let limit = Math.max(1, Math.floor(Number(initialLimit) || 1));
  let active = 0;
  let tokenCounter = 0;
  const waiters = [];
  const holders = new Map();

  function holderList() {
    return [...holders.entries()].map(([token, info]) => ({
      token,
      taskId: info.taskId ?? null,
      label: info.label ?? null,
      acquiredAt: info.acquiredAt,
    }));
  }

  function makeToken() {
    tokenCounter += 1;
    return `sem-${tokenCounter}-${Date.now().toString(36)}`;
  }

  function grant(waiter) {
    active += 1;
    holders.set(waiter.token, {
      taskId: waiter.taskId ?? null,
      label: waiter.label ?? null,
      acquiredAt: Date.now(),
    });
    if (waiter.signal && waiter.abortHandler) {
      try {
        waiter.signal.removeEventListener('abort', waiter.abortHandler);
      } catch {
        /* ignore */
      }
    }
    if (waiter.timer) {
      clearTimeout(waiter.timer);
      waiter.timer = null;
    }
  }

  function pump() {
    while (active < limit && waiters.length > 0) {
      const next = waiters.shift();
      grant(next);
      next.resolve(next.token);
    }
  }

  function setLimit(nextLimit) {
    const n = Math.floor(Number(nextLimit));
    if (Number.isFinite(n) && n >= 1) {
      limit = n;
      pump();
    }
  }

  function acquire(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const { timeoutMs, signal, taskId = null, label = null } = opts;
    if (signal?.aborted) {
      return Promise.reject(new AbortError('Aborted before acquiring semaphore'));
    }
    const token = makeToken();
    if (active < limit) {
      active += 1;
      holders.set(token, { taskId, label, acquiredAt: Date.now() });
      return Promise.resolve(token);
    }
    return new Promise((resolve, reject) => {
      const queuedAt = Date.now();
      const waiter = { token, resolve, reject, taskId, label, queuedAt, timer: null, signal, abortHandler: null };
      waiters.push(waiter);

      const removeWaiter = () => {
        const idx = waiters.indexOf(waiter);
        if (idx >= 0) waiters.splice(idx, 1);
        if (waiter.timer) {
          clearTimeout(waiter.timer);
          waiter.timer = null;
        }
        if (waiter.signal && waiter.abortHandler) {
          try {
            waiter.signal.removeEventListener('abort', waiter.abortHandler);
          } catch {
            /* ignore */
          }
          waiter.abortHandler = null;
        }
      };

      if (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 0) {
        const waitMs = Math.max(0, Number(timeoutMs));
        waiter.timer = setTimeout(() => {
          const idx = waiters.indexOf(waiter);
          if (idx < 0) return;
          const waitedMs = Date.now() - queuedAt;
          removeWaiter();
          const holderSnapshot = holderList();
          const pending = waiters.length;
          reject(
            new SemaphoreTimeoutError(
              `Semaphore busy: ${active}/${limit} active, timed out after ${waitedMs}ms`,
              { holders: holderSnapshot, active, limit, pending, waitedMs },
            ),
          );
        }, waitMs);
      }

      if (signal && typeof signal.addEventListener === 'function') {
        waiter.abortHandler = () => {
          const idx = waiters.indexOf(waiter);
          if (idx < 0) return;
          removeWaiter();
          reject(new AbortError('Aborted while waiting for semaphore'));
        };
        if (signal.aborted) {
          waiter.abortHandler();
          return;
        }
        signal.addEventListener('abort', waiter.abortHandler, { once: true });
      }
    });
  }

  function release(token) {
    if (token !== undefined) {
      if (!holders.has(token)) return;
      holders.delete(token);
      if (active > 0) active -= 1;
      pump();
      return;
    }
    if (holders.size > 0) {
      const firstKey = holders.keys().next().value;
      holders.delete(firstKey);
      if (active > 0) active -= 1;
      pump();
      return;
    }
    if (active > 0) {
      active -= 1;
      pump();
    }
  }

  async function run(fn, options = {}) {
    const token = await acquire(options);
    try {
      return await fn(token);
    } finally {
      release(token);
    }
  }

  return {
    acquire,
    release,
    run,
    setLimit,
    getHolders: holderList,
    get active() {
      return active;
    },
    get limit() {
      return limit;
    },
    get pending() {
      return waiters.length;
    },
  };
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

export function expandHome(input) {
  const s = String(input ?? '');
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

function clampPositiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function clampNonNegativeNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function clampNumberRange(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampIntRange(value, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function clampIntMin(value, min, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.floor(n));
}

function parseEnvFlag(value) {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  const s = String(value).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return undefined;
}

function parseEnvNonNegative(value) {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function firstLine(text) {
  return String(text ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
}

function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '0ms';
  if (n < 1000) return `${Math.round(n)}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

function normalizeStringList(value) {
  if (Array.isArray(value)) {
    return value
      .filter((v) => typeof v === 'string')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return [];
    if (s.includes('\n')) {
      return s.split(/\r?\n/).map((v) => v.trim()).filter(Boolean);
    }
    return s.split(',').map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

function resolveWorkspace(dir) {
  const s = typeof dir === 'string' ? dir.trim() : '';
  return path.resolve(s ? expandHome(s) : process.cwd());
}

function capTail(text, maxChars) {
  const s = String(text ?? '');
  const max = clampPositiveInt(maxChars, 12000);
  if (s.length <= max) return s;
  const omitted = s.length - max;
  return `...(truncated ${omitted} chars)...\n${s.slice(s.length - max)}`;
}

function lastNonEmptyLines(text, count) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-count)
    .join('\n');
}

// ---------------------------------------------------------------------------
// Multimodal classification helpers
// ---------------------------------------------------------------------------

const FRONTEND_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.scss', '.sass', '.less',
  '.jsx', '.tsx', '.vue', '.svelte', '.astro',
]);
const IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.avif', '.ico',
]);
const VISUAL_NAME_RE =
  /mockup|design|figma|wireframe|diagram|flow|page|layout|prototype|设计|架构|流程|原型|\barch\b|\bui\b/i;
const VISUAL_CONTENT_RE =
  /设计稿|架构图|流程图|原型|视觉|界面|页面|mockup|wireframe|diagram|architecture|screenshot|layout|\bUI\b/i;
const LAYOUT_STYLE_RE =
  /display:|flex|grid|position:|@media|keyframes|className|style=|<div|<section|<main|<header|<nav|<form|<table|<button|tailwind/i;

export function normalizeMultimodalMode(value) {
  if (value === true) return 'force';
  if (value === false) return 'off';
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'auto' || v === 'force' || v === 'off') return v;
  }
  return 'auto';
}

function isTextOnlyModel(model) {
  return /glm-5\.3/i.test(String(model ?? ''));
}

function resolveExistingFiles(workspaceDir, assets = []) {
  const existingFiles = [];
  const unresolvedFiles = [];
  const seen = new Set();
  const seenUnresolved = new Set();
  for (const asset of Array.isArray(assets) ? assets : []) {
    const raw = typeof asset === 'string' ? asset.trim() : '';
    if (!raw) continue;
    const resolved = path.resolve(workspaceDir, expandHome(raw));
    try {
      if (!fs.statSync(resolved).isFile()) {
        if (!seenUnresolved.has(raw)) {
          seenUnresolved.add(raw);
          unresolvedFiles.push(raw);
        }
        continue;
      }
    } catch {
      if (!seenUnresolved.has(raw)) {
        seenUnresolved.add(raw);
        unresolvedFiles.push(raw);
      }
      continue;
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    existingFiles.push(resolved);
  }
  return { existingFiles, unresolvedFiles };
}

function readFileHead(absPath, maxBytes = 8192) {
  let fd = null;
  try {
    fd = fs.openSync(absPath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytes = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytes).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function scanUntrackedFrontendFiles(workspaceDir, candidates = []) {
  const stats = [];
  const seen = new Set();
  for (const rawCandidate of Array.isArray(candidates) ? candidates : []) {
    const raw = typeof rawCandidate === 'string' ? rawCandidate.trim() : '';
    if (!raw) continue;
    const ext = path.extname(raw).toLowerCase();
    if (!FRONTEND_EXTENSIONS.has(ext)) continue;
    const resolved = path.resolve(workspaceDir, expandHome(raw));
    if (seen.has(resolved)) continue;
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    seen.add(resolved);
    const head = readFileHead(resolved, 8192);
    const lines = head.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    stats.push({
      path: raw,
      added: lines.length,
      addedLines: lines,
    });
  }
  return stats;
}

export function detectMajorFrontendChange(diffText, targetPaths = [], mode = '', untrackedFiles = []) {
  const targets = normalizeStringList(targetPaths);
  const frontendTargets = targets.filter((p) => FRONTEND_EXTENSIONS.has(path.extname(p).toLowerCase()));
  const text = String(diffText ?? '');
  const untrackedEntries = (Array.isArray(untrackedFiles) ? untrackedFiles : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => {
      const p = typeof entry.path === 'string' ? entry.path.trim() : '';
      if (!p || !FRONTEND_EXTENSIONS.has(path.extname(p).toLowerCase())) return null;
      const addedRaw = Number(entry.added);
      const added = Number.isFinite(addedRaw) ? Math.max(0, addedRaw) : 0;
      if (added <= 0) return null;
      const addedLines = Array.isArray(entry.addedLines)
        ? entry.addedLines.map((line) => String(line))
        : typeof entry.text === 'string'
          ? entry.text.split(/\r?\n/)
          : [];
      return {
        path: p,
        added,
        deleted: 0,
        isNew: true,
        isDeleted: false,
        addedLines,
      };
    })
    .filter(Boolean);

  if (!text.trim()) {
    if (untrackedEntries.length === 0) {
      return mode === 'diff_review' && frontendTargets.length >= 3;
    }
    if (mode === 'diff_review' && frontendTargets.length >= 3) return true;
  }

  const files = [];
  let current = null;
  if (text.trim()) {
    for (const line of text.split(/\r?\n/)) {
      const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (header) {
        if (current) files.push(current);
        current = {
          path: (header[2] || header[1] || '').trim(),
          added: 0,
          deleted: 0,
          isNew: false,
          isDeleted: false,
          addedLines: [],
        };
        continue;
      }
      if (!current) continue;
      if (/^new file mode /.test(line)) {
        current.isNew = true;
      } else if (/^deleted file mode /.test(line)) {
        current.isDeleted = true;
      } else if (line.startsWith('+') && !line.startsWith('+++')) {
        current.added += 1;
        current.addedLines.push(line.slice(1));
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        current.deleted += 1;
      }
    }
    if (current) files.push(current);
  }
  for (const entry of untrackedEntries) {
    if (!files.some((f) => f.path === entry.path)) files.push(entry);
  }

  // Pure deletions never count as a major frontend change.
  const frontendFiles = files.filter(
    (f) =>
      FRONTEND_EXTENSIONS.has(path.extname(f.path).toLowerCase()) &&
      !f.isDeleted &&
      f.added > 0,
  );
  if (frontendFiles.length === 0) return false;

  const newFrontend = frontendFiles.filter((f) => f.isNew);
  if (newFrontend.some((f) => f.added >= 15) || newFrontend.length >= 2) return true;

  const totalAdded = frontendFiles.reduce((sum, f) => sum + f.added, 0);
  if (frontendFiles.length >= 2 && totalAdded >= 20) return true;

  for (const f of frontendFiles) {
    if (f.added >= 40) return true;
    if (f.added >= 15 && f.addedLines.some((line) => LAYOUT_STYLE_RE.test(line))) return true;
  }
  return false;
}

export function classifyReviewMultimodal({
  mode = '',
  content = '',
  targetPaths = [],
  attachments = [],
  diffText = '',
  multimodalMode = 'auto',
  untrackedFiles = [],
} = {}) {
  const targets = normalizeStringList(targetPaths);
  const attachmentList = normalizeStringList(attachments);
  const assetSource = [];
  const seen = new Set();
  for (const item of [...attachmentList, ...targets]) {
    if (!seen.has(item)) {
      seen.add(item);
      assetSource.push(item);
    }
  }

  const imageAssets = [];
  const pdfAssets = [];
  for (const item of assetSource) {
    const ext = path.extname(item).toLowerCase();
    if (IMAGE_EXTENSIONS.has(ext)) imageAssets.push(item);
    else if (ext === '.pdf') pdfAssets.push(item);
  }
  const allAssets = [...new Set([...imageAssets, ...pdfAssets])];

  const majorFrontendChange = detectMajorFrontendChange(diffText, targets, mode, untrackedFiles);

  const targetSet = new Set();
  for (const t of targets) {
    targetSet.add(t);
    targetSet.add(path.normalize(t));
  }
  const imageInTargets = imageAssets.some((img) => targetSet.has(img) || targetSet.has(path.normalize(img)));
  const contentText = String(content ?? '');
  const diffEmpty = !String(diffText ?? '').trim();

  let standaloneVisualReview = false;
  let auxiliaryImage = false;
  if (imageAssets.length > 0) {
    const visualNameMatch = imageAssets.some((img) => VISUAL_NAME_RE.test(path.basename(img)));
    const visualContentMatch = VISUAL_CONTENT_RE.test(contentText);
    const countCanTriggerStandalone =
      mode !== 'diff_review' || diffEmpty || visualNameMatch || visualContentMatch;
    const byCount = imageAssets.length >= 2 && countCanTriggerStandalone;
    const byName = visualNameMatch;
    const byContext =
      (mode !== 'diff_review' && visualContentMatch) ||
      (diffEmpty && imageInTargets);
    standaloneVisualReview = byCount || byName || byContext;
    if (!standaloneVisualReview) auxiliaryImage = true;
  }

  const modeValue = normalizeMultimodalMode(multimodalMode);
  let route;
  let reason;
  if (modeValue === 'force') {
    route = 'multimodal_direct';
    reason = 'explicit_force';
  } else if (modeValue === 'off') {
    route = 'text_only';
    reason = 'explicit_off';
  } else if (majorFrontendChange || standaloneVisualReview) {
    route = 'multimodal_direct';
    reason = majorFrontendChange ? 'major_frontend_change' : 'standalone_visual_review';
  } else if (pdfAssets.length > 0 || imageAssets.length > 0) {
    route = 'l4_assist_text';
    reason = pdfAssets.length > 0 ? 'pdf_l4_assist' : (auxiliaryImage ? 'auxiliary_image_l4_assist' : 'visual_l4_assist');
  } else {
    route = 'text_only';
    reason = 'no_multimodal_assets';
  }

  return {
    route,
    reason,
    imageAssets,
    pdfAssets,
    allAssets,
    majorFrontendChange,
    standaloneVisualReview,
    auxiliaryImage,
  };
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Reads and parses router-config.json fresh from disk every call.
 * Expands a leading `~` in `log_dir`.
 */
export function loadConfig(configPath) {
  const rawPath = configPath || process.env.OPENCODE_ROUTER_CONFIG || DEFAULT_CONFIG_PATH;
  const resolved = path.resolve(expandHome(rawPath));
  let raw;
  try {
    raw = fs.readFileSync(resolved, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read router config at ${resolved}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in router config ${resolved}: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Router config ${resolved} must be a JSON object`);
  }
  const exploreObj =
    parsed.explore && typeof parsed.explore === 'object' && !Array.isArray(parsed.explore)
      ? parsed.explore
      : {};
  const coderObj =
    parsed.coder && typeof parsed.coder === 'object' && !Array.isArray(parsed.coder)
      ? parsed.coder
      : {};
  const coderFastObj =
    parsed.coder_fast && typeof parsed.coder_fast === 'object' && !Array.isArray(parsed.coder_fast)
      ? parsed.coder_fast
      : {};
  const warmServerObj =
    parsed.warm_server && typeof parsed.warm_server === 'object' && !Array.isArray(parsed.warm_server)
      ? parsed.warm_server
      : {};
  const fallbackChain = Array.isArray(parsed.fallback_chain)
    ? parsed.fallback_chain.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    : [];
  const routingPolicyObj =
    parsed.routing_policy && typeof parsed.routing_policy === 'object' && !Array.isArray(parsed.routing_policy)
      ? parsed.routing_policy
      : {};
  const dashboardObj =
    parsed.dashboard && typeof parsed.dashboard === 'object' && !Array.isArray(parsed.dashboard)
      ? parsed.dashboard
      : {};
  const concurrencyObj =
    parsed.concurrency && typeof parsed.concurrency === 'object' && !Array.isArray(parsed.concurrency)
      ? parsed.concurrency
      : {};
  const swarmObj =
    parsed.swarm && typeof parsed.swarm === 'object' && !Array.isArray(parsed.swarm)
      ? parsed.swarm
      : {};
  const workflowObj =
    parsed.workflow && typeof parsed.workflow === 'object' && !Array.isArray(parsed.workflow)
      ? parsed.workflow
      : {};
  const blackboardObj =
    parsed.blackboard && typeof parsed.blackboard === 'object' && !Array.isArray(parsed.blackboard)
      ? parsed.blackboard
      : {};
  const workflow = {
    ...DEFAULT_WORKFLOW,
    ...workflowObj,
    max_stages: clampIntRange(workflowObj.max_stages, 1, 64, DEFAULT_WORKFLOW.max_stages),
    max_parallel_per_stage: clampIntRange(
      workflowObj.max_parallel_per_stage,
      1,
      16,
      DEFAULT_WORKFLOW.max_parallel_per_stage,
    ),
    max_total_reworks: clampIntRange(
      workflowObj.max_total_reworks,
      0,
      20,
      DEFAULT_WORKFLOW.max_total_reworks,
    ),
    default_verify_fix_rounds: clampIntRange(
      workflowObj.default_verify_fix_rounds,
      0,
      5,
      DEFAULT_WORKFLOW.default_verify_fix_rounds,
    ),
    default_review_rework_rounds: clampIntRange(
      workflowObj.default_review_rework_rounds,
      0,
      5,
      DEFAULT_WORKFLOW.default_review_rework_rounds,
    ),
    max_stage_summary_chars: clampIntMin(
      workflowObj.max_stage_summary_chars,
      100,
      DEFAULT_WORKFLOW.max_stage_summary_chars,
    ),
    max_final_summary_chars: clampIntMin(
      workflowObj.max_final_summary_chars,
      200,
      DEFAULT_WORKFLOW.max_final_summary_chars,
    ),
  };
  const blackboard = {
    ...DEFAULT_BLACKBOARD,
    ...blackboardObj,
    enabled: blackboardObj.enabled !== false,
    max_entries_per_scope: clampIntRange(
      blackboardObj.max_entries_per_scope,
      10,
      500,
      DEFAULT_BLACKBOARD.max_entries_per_scope,
    ),
    max_entry_chars: clampIntRange(
      blackboardObj.max_entry_chars,
      80,
      2000,
      DEFAULT_BLACKBOARD.max_entry_chars,
    ),
    max_prompt_chars: clampIntRange(
      blackboardObj.max_prompt_chars,
      300,
      10000,
      DEFAULT_BLACKBOARD.max_prompt_chars,
    ),
    max_prompt_entries: clampIntRange(
      blackboardObj.max_prompt_entries,
      4,
      100,
      DEFAULT_BLACKBOARD.max_prompt_entries,
    ),
  };
  const swarmProfilesRaw =
    swarmObj.profiles && typeof swarmObj.profiles === 'object' && !Array.isArray(swarmObj.profiles)
      ? swarmObj.profiles
      : {};
  const swarmProfiles = {
    coder: { ...DEFAULT_SWARM.profiles.coder, ...(swarmProfilesRaw.coder || {}) },
    explore: { ...DEFAULT_SWARM.profiles.explore, ...(swarmProfilesRaw.explore || {}) },
  };
  for (const [k, v] of Object.entries(swarmProfilesRaw)) {
    if (k === 'worker_light' || k === 'coder' || k === 'explore') continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      swarmProfiles[k] = { ...v };
    }
  }
  const rawSwarmDefaultProfile =
    typeof swarmObj.default_profile === 'string' && swarmObj.default_profile.trim()
      ? swarmObj.default_profile.trim()
      : DEFAULT_SWARM.default_profile;
  const resolvedSwarmDefaultProfile =
    rawSwarmDefaultProfile === 'worker_light' ? 'coder' : rawSwarmDefaultProfile;
  const verifyObj =
    parsed.verify && typeof parsed.verify === 'object' && !Array.isArray(parsed.verify)
      ? parsed.verify
      : {};
  const criticObj =
    parsed.critic && typeof parsed.critic === 'object' && !Array.isArray(parsed.critic)
      ? parsed.critic
      : {};
  const criticFallback = Array.isArray(criticObj.fallback)
    ? criticObj.fallback
        .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
        .map((entry) => ({ ...entry }))
    : DEFAULT_CRITIC.fallback.map((entry) => ({ ...entry }));
  const criticMultimodal =
    criticObj.multimodal && typeof criticObj.multimodal === 'object' && !Array.isArray(criticObj.multimodal)
      ? { ...DEFAULT_CRITIC.multimodal, ...criticObj.multimodal }
      : { ...DEFAULT_CRITIC.multimodal };
  const reviewScoutObj =
    parsed.review_scout && typeof parsed.review_scout === 'object' && !Array.isArray(parsed.review_scout)
      ? parsed.review_scout
      : {};
  const reviewScoutFallback = Array.isArray(reviewScoutObj.fallback)
    ? reviewScoutObj.fallback
        .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
        .map((entry) => ({ ...entry }))
    : DEFAULT_REVIEW_SCOUT.fallback.map((entry) => ({ ...entry }));
  const maxParallelTasks = clampPositiveInt(
    concurrencyObj.max_parallel_tasks,
    DEFAULT_CONCURRENCY.max_parallel_tasks,
  );
  const maxParallelWrites = clampPositiveInt(
    concurrencyObj.max_parallel_writes,
    DEFAULT_CONCURRENCY.max_parallel_writes,
  );
  const mergeRoleWithOptionalChains = (defaults, rawRole) => {
    const merged = { ...defaults, ...rawRole };
    if (Array.isArray(rawRole.single_chain)) {
      merged.single_chain = rawRole.single_chain
        .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
        .map((entry) => ({ ...entry }));
    } else {
      delete merged.single_chain;
    }
    if (Array.isArray(rawRole.multi_chain)) {
      merged.multi_chain = rawRole.multi_chain
        .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
        .map((entry) => ({ ...entry }));
    } else {
      delete merged.multi_chain;
    }
    return merged;
  };
  const filterChain = (list) =>
    Array.isArray(list)
      ? list.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)).map((entry) => ({ ...entry }))
      : null;
  const coderFast = { ...DEFAULT_CODER_FAST, ...coderFastObj };
  const coderFastSingle = filterChain(coderFastObj.single_chain);
  const coderFastMulti = filterChain(coderFastObj.multi_chain);
  if (coderFastSingle) coderFast.single_chain = coderFastSingle;
  else coderFast.single_chain = DEFAULT_CODER_FAST.single_chain.map((entry) => ({ ...entry }));
  if (coderFastMulti) coderFast.multi_chain = coderFastMulti;
  else coderFast.multi_chain = DEFAULT_CODER_FAST.multi_chain.map((entry) => ({ ...entry }));
  const envSyncDeadline = parseEnvNonNegative(process.env.OPENCODE_ROUTER_SYNC_DEADLINE_SEC);
  const envAutoBackground = parseEnvFlag(process.env.OPENCODE_ROUTER_AUTO_BACKGROUND_ON_SYNC_DEADLINE);
  const envIdleTimeout = parseEnvNonNegative(process.env.OPENCODE_ROUTER_IDLE_TIMEOUT_SEC);
  const envPreferPaid = parseEnvFlag(process.env.OPENCODE_ROUTER_PREFER_PAID);
  const envDisableWarm = parseEnvFlag(process.env.OPENCODE_ROUTER_DISABLE_WARM_SERVER);
  const syncDeadlineSec =
    envSyncDeadline !== undefined
      ? envSyncDeadline
      : clampNonNegativeNumber(parsed.sync_deadline_sec, DEFAULT_SYNC_DEADLINE_SEC);
  const autoBackgroundOnSyncDeadline =
    envAutoBackground !== undefined
      ? envAutoBackground
      : parsed.auto_background_on_sync_deadline !== undefined
        ? parsed.auto_background_on_sync_deadline !== false
        : DEFAULT_AUTO_BACKGROUND_ON_SYNC_DEADLINE;
  const idleTimeoutSec =
    envIdleTimeout !== undefined
      ? envIdleTimeout
      : clampNonNegativeNumber(parsed.idle_timeout_sec, DEFAULT_IDLE_TIMEOUT_SEC);
  const preferPaid =
    envPreferPaid !== undefined
      ? envPreferPaid
      : parsed.prefer_paid === true;
  const freeTierCooldownSec = clampNonNegativeNumber(
    parsed.free_tier_cooldown_sec,
    DEFAULT_FREE_TIER_COOLDOWN_SEC,
  );
  const freeTierGoActiveCooldownSec = clampNumberRange(
    parsed.free_tier_go_active_cooldown_sec,
    60,
    86400,
    DEFAULT_FREE_TIER_GO_ACTIVE_COOLDOWN_SEC,
  );
  const conversationPaidTtlSec = clampNonNegativeNumber(
    parsed.conversation_paid_ttl_sec,
    DEFAULT_CONVERSATION_PAID_TTL_SEC,
  );
  const variantUnavailableTtlSec = clampNonNegativeNumber(
    parsed.variant_unavailable_ttl_sec,
    DEFAULT_VARIANT_UNAVAILABLE_TTL_SEC,
  );
  return {
    ...parsed,
    explore: mergeRoleWithOptionalChains(DEFAULT_EXPLORE, exploreObj),
    coder: mergeRoleWithOptionalChains(DEFAULT_CODER, coderObj),
    coder_fast: coderFast,
    verify: {
      timeout_sec: clampPositiveInt(verifyObj.timeout_sec, DEFAULT_VERIFY.timeout_sec),
    },
    fallback_chain: fallbackChain.map((entry) => ({ ...entry })),
    concurrency: {
      max_parallel_tasks: maxParallelTasks,
      max_parallel_writes: maxParallelWrites,
      write_queue_timeout_sec: clampNonNegativeNumber(
        concurrencyObj.write_queue_timeout_sec,
        DEFAULT_CONCURRENCY.write_queue_timeout_sec,
      ),
    },
    sync_deadline_sec: syncDeadlineSec,
    auto_background_on_sync_deadline: autoBackgroundOnSyncDeadline,
    idle_timeout_sec: idleTimeoutSec,
    prefer_paid: preferPaid,
    free_tier_cooldown_sec: freeTierCooldownSec,
    free_tier_go_active_cooldown_sec: freeTierGoActiveCooldownSec,
    conversation_paid_ttl_sec: conversationPaidTtlSec,
    variant_unavailable_ttl_sec: variantUnavailableTtlSec,
    warm_server: {
      enabled: envDisableWarm === true ? false : warmServerObj.enabled !== false,
      auto_start: warmServerObj.auto_start !== false,
      host:
        typeof warmServerObj.host === 'string' && warmServerObj.host.trim()
          ? warmServerObj.host.trim()
          : DEFAULT_WARM_SERVER.host,
      port: clampPositiveInt(warmServerObj.port, DEFAULT_WARM_SERVER.port),
      startup_timeout_ms: clampPositiveInt(
        warmServerObj.startup_timeout_ms,
        DEFAULT_WARM_SERVER.startup_timeout_ms,
      ),
    },
    swarm: {
      default_profile: resolvedSwarmDefaultProfile,
      max_concurrency: clampPositiveInt(swarmObj.max_concurrency, DEFAULT_SWARM.max_concurrency),
      profiles: swarmProfiles,
    },
    critic: {
      ...DEFAULT_CRITIC,
      ...criticObj,
      multimodal: criticMultimodal,
      fallback: criticFallback,
    },
    review_scout: {
      ...mergeRoleWithOptionalChains(DEFAULT_REVIEW_SCOUT, reviewScoutObj),
      enabled: reviewScoutObj.enabled !== false,
      timeout_sec: clampPositiveInt(reviewScoutObj.timeout_sec, DEFAULT_REVIEW_SCOUT.timeout_sec),
      auto_trigger_diff_chars: clampPositiveInt(
        reviewScoutObj.auto_trigger_diff_chars,
        DEFAULT_REVIEW_SCOUT.auto_trigger_diff_chars,
      ),
      auto_trigger_content_chars: clampPositiveInt(
        reviewScoutObj.auto_trigger_content_chars,
        DEFAULT_REVIEW_SCOUT.auto_trigger_content_chars,
      ),
      auto_trigger_min_files: clampPositiveInt(
        reviewScoutObj.auto_trigger_min_files,
        DEFAULT_REVIEW_SCOUT.auto_trigger_min_files,
      ),
      fallback: reviewScoutFallback,
    },
    max_output_chars: clampPositiveInt(parsed.max_output_chars, DEFAULT_MAX_OUTPUT_CHARS),
    opencode_server_url:
      typeof parsed.opencode_server_url === 'string' && parsed.opencode_server_url.trim()
        ? parsed.opencode_server_url.trim()
        : DEFAULT_SERVER_URL,
    log_dir: expandHome(parsed.log_dir || DEFAULT_LOG_DIR),
    routing_policy: {
      mandatory_delegation: routingPolicyObj.mandatory_delegation !== false,
      max_direct_read_lines: clampPositiveInt(
        routingPolicyObj.max_direct_read_lines,
        DEFAULT_ROUTING_POLICY.max_direct_read_lines,
      ),
    },
    dashboard: {
      enabled: dashboardObj.enabled !== false,
      host:
        typeof dashboardObj.host === 'string' && dashboardObj.host.trim()
          ? dashboardObj.host.trim()
          : DEFAULT_DASHBOARD.host,
      port: clampPositiveInt(dashboardObj.port, DEFAULT_DASHBOARD.port),
      auto_start: dashboardObj.auto_start !== false,
    },
    workflow,
    blackboard,
  };
}

export function stripModelVariant(modelSpec) {
  if (modelSpec === null || modelSpec === undefined) return '';
  const spec = typeof modelSpec === 'string' ? modelSpec : String(modelSpec);
  const hashIdx = spec.lastIndexOf('#');
  return hashIdx === -1 ? spec : spec.slice(0, hashIdx);
}

export function formatModelSpec(model, variant) {
  if (variant === undefined) return model;
  const base = typeof model === 'string' ? model : String(model ?? '');
  const stripped = stripModelVariant(base);
  if (variant === null || variant === '') return stripped;
  if (typeof variant === 'string' && variant.length > 0) {
    return `${stripped}#${variant}`;
  }
  return stripped;
}

/**
 * Resolves a stable conversation key used for conversation-scoped cooldowns.
 * Priority:
 *   input.conversation_id -> options.defaultConversationId -> env OPENCODE_ROUTER_CONVERSATION_ID
 *   -> ANTIGRAVITY_CONVERSATION_ID -> CONVERSATION_ID -> GEMINI_CONVERSATION_ID
 *   -> JULES_SESSION_ID -> 'global'.
 */
export function resolveConversationKey(input = {}, options = {}) {
  const candidates = [
    input?.conversation_id,
    options?.defaultConversationId,
    process.env.OPENCODE_ROUTER_CONVERSATION_ID,
    process.env.ANTIGRAVITY_CONVERSATION_ID,
    process.env.CONVERSATION_ID,
    process.env.GEMINI_CONVERSATION_ID,
    process.env.JULES_SESSION_ID,
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const normalized = String(candidate).trim();
    if (normalized) return normalized;
  }
  return 'global';
}

/** Token estimate used by the fallback context-budget check. */
export function estimatePromptTokens(prompt) {
  const text = typeof prompt === 'string' ? prompt : String(prompt ?? '');
  return Math.ceil(text.length / 3.5);
}

// ---------------------------------------------------------------------------
// Child environment
// ---------------------------------------------------------------------------

/**
 * Merges NO_PROXY=127.0.0.1,localhost into a copy of the parent environment so
 * local hot servers and the built-in background service never go through a proxy.
 * Also ensures ~/.opencode/bin is on PATH so non-login shells can find opencode.
 */
export function isWorkerSubagentContext() {
  return (
    process.env.OPENCODE_ROUTER_SUBAGENT === '1' ||
    process.env.OPENCODE_ROUTER_WORKER_ROLE === 'worker'
  );
}

export function buildChildEnv(extraEnv = {}) {
  const env = { ...process.env, ...(extraEnv && typeof extraEnv === 'object' ? extraEnv : {}) };
  const existing = env.NO_PROXY || env.no_proxy || '';
  const parts = String(existing)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ['127.0.0.1', 'localhost']) {
    if (!parts.some((p) => p.toLowerCase() === host)) parts.push(host);
  }
  const merged = parts.join(',');
  env.NO_PROXY = merged;
  env.no_proxy = merged;

  const opencodeBinDir = path.join(os.homedir(), '.opencode', 'bin');
  const pathParts = String(env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean);
  if (!pathParts.includes(opencodeBinDir)) {
    pathParts.push(opencodeBinDir);
  }
  env.PATH = pathParts.join(path.delimiter);
  return env;
}

// ---------------------------------------------------------------------------
// Reasoning / thinking stripping and OpenCode JSON output parsing
// ---------------------------------------------------------------------------

const THINK_BLOCK_RE = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;

/** Removes inline  thinking...</think>, <thinking>...</thinking>, <reasoning>...</reasoning> blocks. */
export function stripThinkingTags(input) {
  return String(input ?? '')
    .replace(THINK_BLOCK_RE, '')
    .replace(/<(think|thinking|reasoning)>[\s\S]*$/i, '');
}

function parseErrorResponseBody(response) {
  if (!response || typeof response.body !== 'string') return null;
  const body = response.body.trim();
  if (!body) return null;
  let type = '';
  let message = '';
  let summary = '';
  try {
    const parsed = JSON.parse(body);
    const inner =
      parsed && typeof parsed === 'object'
        ? parsed.error && typeof parsed.error === 'object'
          ? parsed.error
          : parsed
        : null;
    if (inner && typeof inner === 'object') {
      if (typeof inner.type === 'string' && inner.type.trim()) type = inner.type.trim();
      if (typeof inner.message === 'string' && inner.message.trim()) {
        message = inner.message.trim();
      } else if (typeof parsed?.message === 'string' && parsed.message.trim()) {
        message = parsed.message.trim();
      }
    }
    summary = [type, message].filter(Boolean).join(': ');
    if (!summary) summary = body.replace(/\s+/g, ' ').trim().slice(0, 180);
  } catch {
    summary = body.replace(/\s+/g, ' ').trim().slice(0, 180);
  }
  if (summary.length > 220) summary = `${summary.slice(0, 217)}...`;
  if (!summary) return null;
  return { type, message, summary };
}

function enrichErrorMessage(err, base) {
  if (!err || typeof err !== 'object') return base;
  const type = typeof err.type === 'string' && err.type.trim() ? err.type.trim() : '';
  const rawStatus = err.status ?? err.statusCode;
  let statusValue = null;
  if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
    statusValue = rawStatus;
  } else if (typeof rawStatus === 'string' && /^\d+$/.test(rawStatus.trim())) {
    statusValue = Number(rawStatus.trim());
  }
  let code = '';
  if (typeof err.code === 'string' && err.code.trim()) code = err.code.trim();
  else if (typeof err.code === 'number' && Number.isFinite(err.code)) code = String(err.code);
  const bodyInfo = parseErrorResponseBody(err.response);
  if (!type && statusValue === null && !code && !bodyInfo) return base;

  const tags = [];
  if (type) tags.push(type);
  if (statusValue !== null) tags.push(`status=${statusValue}`);
  if (code && code !== type) tags.push(`code=${code}`);
  const parts = [];
  if (tags.length > 0) parts.push(`[${tags.join(' ')}]`);
  const baseStr = typeof base === 'string' ? base.trim() : '';
  if (baseStr) parts.push(baseStr);
  if (bodyInfo) {
    const alreadyInBase =
      (!bodyInfo.type || baseStr.includes(bodyInfo.type)) &&
      (!bodyInfo.message || baseStr.includes(bodyInfo.message));
    if (!alreadyInBase) parts.push(`body: ${bodyInfo.summary}`);
  }
  return parts.join(' ').trim() || base;
}

function extractErrorMessage(err) {
  if (err === null || err === undefined) return '';
  if (typeof err === 'string') return err.trim();
  if (typeof err === 'number' || typeof err === 'boolean') return String(err);
  if (err instanceof Error) return enrichErrorMessage(err, err.message || String(err));
  if (typeof err === 'object') {
    if (typeof err.message === 'string' && err.message.trim()) {
      const name = typeof err.name === 'string' ? err.name.trim() : '';
      const base =
        name && !err.message.includes(name) ? `${name}: ${err.message.trim()}` : err.message.trim();
      return enrichErrorMessage(err, base);
    }
    if (typeof err.data === 'string' && err.data.trim()) return enrichErrorMessage(err, err.data.trim());
    if (err.data && typeof err.data === 'object') {
      const nested = extractErrorMessage(err.data);
      if (nested) return enrichErrorMessage(err, nested);
    }
    if (typeof err.error === 'string' && err.error.trim()) return enrichErrorMessage(err, err.error.trim());
    if (err.error && typeof err.error === 'object') {
      const nested = extractErrorMessage(err.error);
      if (nested) return enrichErrorMessage(err, nested);
    }
    if (typeof err.detail === 'string' && err.detail.trim()) return enrichErrorMessage(err, err.detail.trim());
    if (typeof err.reason === 'string' && err.reason.trim()) return enrichErrorMessage(err, err.reason.trim());
    if (typeof err.text === 'string' && err.text.trim()) return enrichErrorMessage(err, err.text.trim());
    if (typeof err.name === 'string' && err.name.trim()) return enrichErrorMessage(err, err.name.trim());
    let fallback;
    try {
      fallback = JSON.stringify(err);
    } catch {
      fallback = String(err);
    }
    return enrichErrorMessage(err, fallback);
  }
  return String(err);
}

function buildParsedUsage(tokens, cost) {
  const total =
    (Number(tokens?.input) || 0) +
    (Number(tokens?.output) || 0) +
    (Number(tokens?.reasoning) || 0) +
    (Number(tokens?.cacheRead) || 0) +
    (Number(tokens?.cacheWrite) || 0);
  return {
    input: Number(tokens?.input) || 0,
    output: Number(tokens?.output) || 0,
    reasoning: Number(tokens?.reasoning) || 0,
    cacheRead: Number(tokens?.cacheRead) || 0,
    cacheWrite: Number(tokens?.cacheWrite) || 0,
    cache_read: Number(tokens?.cacheRead) || 0,
    cache_write: Number(tokens?.cacheWrite) || 0,
    total,
    cost: Number(cost) || 0,
  };
}

/**
 * Parses newline-delimited JSON events produced by `opencode run --format json`.
 * Only assistant `text` parts are collected. All reasoning/thinking content
 * (reasoning events, reasoning parts, reasoning_content / thinking fields and
 * inline  thinking...</think> blocks) is stripped and never returned.
 *
 * Falls back to plain-text parsing (with  thinking stripping) when stdout is
 * not NDJSON.
 */
export function parseOpenCodeJsonOutput(rawStdout) {
  const raw = typeof rawStdout === 'string' ? rawStdout : String(rawStdout ?? '');
  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  const plainLines = [];
  const events = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          events.push(obj);
          continue;
        }
      } catch {
        // not JSON -> plain output line
      }
    }
    plainLines.push(line);
  }

  if (events.length === 0) {
    return {
      isJson: false,
      text: stripThinkingTags(raw).trim(),
      sessionID: null,
      tokens,
      usage: buildParsedUsage(tokens, 0),
      cost: 0,
      errors: [],
      error: null,
      errorText: '',
      retryAfterMs: null,
      steps: 0,
      reasoningCharsStripped: 0,
    };
  }

  const textChunks = [];
  const errors = [];
  let sessionID = null;
  let cost = 0;
  let steps = 0;
  let reasoningChars = 0;
  let retryAfterMs = null;

  for (const ev of events) {
    const part = ev.part && typeof ev.part === 'object' ? ev.part : null;
    const evType = typeof ev.type === 'string' ? ev.type.toLowerCase() : '';
    const partType = part && typeof part.type === 'string' ? part.type.toLowerCase() : '';

    if (!sessionID) {
      const id = ev.sessionID || ev.session_id || part?.sessionID || part?.session_id;
      if (typeof id === 'string' && id) sessionID = id;
    }

    // Never treat reasoning fields as visible output.
    for (const value of [
      ev.reasoning_content,
      ev.reasoning,
      ev.thinking,
      part?.reasoning_content,
      part?.reasoning,
      part?.thinking,
    ]) {
      if (typeof value === 'string') reasoningChars += value.length;
    }

    // Error events
    if (evType === 'error' || (!evType && ev.error)) {
      const rawErr = ev.error ?? ev.message ?? (part?.type === 'text' ? part.text : null) ?? part ?? ev;
      const msg = extractErrorMessage(rawErr) || 'Unknown OpenCode error';
      errors.push(msg);
      const rawRetry =
        ev.error && typeof ev.error === 'object' ? ev.error.retryAfterMs : undefined;
      const retryCandidate = rawRetry ?? ev.retryAfterMs;
      const retryNum = Number(retryCandidate);
      if (Number.isFinite(retryNum) && retryNum > 0) {
        const retryInt = Math.floor(retryNum);
        if (retryAfterMs === null || retryInt > retryAfterMs) retryAfterMs = retryInt;
      }
      continue;
    }

    // Reasoning / thinking events and parts are strictly dropped.
    if (
      evType === 'reasoning' ||
      evType === 'thinking' ||
      partType === 'reasoning' ||
      partType === 'thinking'
    ) {
      const t =
        (typeof part?.text === 'string' && part.text) ||
        (typeof ev.text === 'string' && ev.text) ||
        (typeof ev.reasoning_content === 'string' && ev.reasoning_content) ||
        (typeof ev.thinking === 'string' && ev.thinking) ||
        '';
      reasoningChars += t.length;
      continue;
    }

    // Token usage / cost from step_finish
    if (evType === 'step_finish' || partType === 'step-finish' || partType === 'step_finish') {
      steps += 1;
      const tk = part?.tokens || ev.tokens;
      if (tk && typeof tk === 'object') {
        tokens.input += Number(tk.input) || 0;
        tokens.output += Number(tk.output) || 0;
        tokens.reasoning += Number(tk.reasoning) || 0;
        tokens.cacheRead += Number(tk.cache?.read ?? tk.cache_read ?? tk.cacheRead) || 0;
        tokens.cacheWrite += Number(tk.cache?.write ?? tk.cache_write ?? tk.cacheWrite) || 0;
      }
      const c = Number(part?.cost ?? ev.cost);
      if (Number.isFinite(c)) cost += c;
      continue;
    }

    // Non-text structural events
    if (
      evType === 'step_start' ||
      evType === 'tool_use' ||
      evType === 'tool_result' ||
      partType === 'step-start' ||
      partType === 'tool' ||
      partType === 'tool-use' ||
      partType === 'tool_result'
    ) {
      continue;
    }

    // Assistant text parts only.
    let chunk = null;
    if (evType === 'text') {
      if (typeof part?.text === 'string') chunk = part.text;
      else if (typeof ev.text === 'string') chunk = ev.text;
      else if (typeof ev.content === 'string') chunk = ev.content;
    } else if (partType === 'text' && typeof part.text === 'string') {
      chunk = part.text;
    }
    if (typeof chunk === 'string' && chunk.length > 0) {
      const cleaned = stripThinkingTags(chunk);
      reasoningChars += chunk.length - cleaned.length;
      if (cleaned.length > 0) textChunks.push(cleaned);
    }
  }

  let text = textChunks.join('');
  if (!text.trim() && plainLines.length > 0) {
    // e.g. JSON events plus a plain text final line on stdout
    text = stripThinkingTags(plainLines.join('\n'));
  }
  text = text.trim();

  return {
    isJson: true,
    text,
    sessionID,
    tokens,
    usage: buildParsedUsage(tokens, cost),
    cost,
    errors,
    error: errors.length > 0 ? errors.join('\n') : null,
    errorText: errors.join(' | '),
    retryAfterMs,
    steps,
    reasoningCharsStripped: reasoningChars,
  };
}

// ---------------------------------------------------------------------------
// Incremental 0-token NDJSON progress tracking
// ---------------------------------------------------------------------------

const PROGRESS_READ_TOOLS = new Set([
  'read',
  'view',
  'view_file',
  'grep',
  'glob',
  'list_dir',
  'find_by_name',
  'read_file',
  'grep_search',
]);
const PROGRESS_EDIT_TOOLS = new Set([
  'edit',
  'write',
  'write_to_file',
  'replace_file_content',
  'patch',
  'apply_patch',
  'multiedit',
  'delete',
  'edit_file',
  'create_file',
  'multi_replace_file_content',
  'delete_file',
]);
const PROGRESS_PATH_KEYS = new Set([
  'filepath',
  'file_path',
  'path',
  'file',
  'filename',
  'file_name',
  'targetfile',
  'target_file',
  'targetfilepath',
  'target_file_path',
  'directory',
  'dir',
  'folder',
  'absolute_path',
  'absolutepath',
]);
const PROGRESS_FALLBACK_KEYS = new Set(['pattern', 'query', 'glob', 'include']);

function extractProgressPaths(input) {
  const primary = [];
  const fallback = [];
  if (!input || typeof input !== 'object') return [];
  for (const [key, value] of Object.entries(input)) {
    const kl = key.toLowerCase();
    const bucket = PROGRESS_PATH_KEYS.has(kl)
      ? primary
      : PROGRESS_FALLBACK_KEYS.has(kl)
        ? fallback
        : null;
    if (!bucket) continue;
    if (typeof value === 'string' && value.trim()) bucket.push(value.trim());
    else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim()) bucket.push(item.trim());
      }
    }
  }
  const patchTextCandidates = ['patch', 'patchText', 'patch_text', 'diff', 'input', 'content'];
  for (const key of patchTextCandidates) {
    const val = input[key];
    if (typeof val !== 'string' || !val.includes('File:')) continue;
    const re = /(?:\*\*\* (?:Add|Update|Delete) File:\s*|\+\+\+ b\/|--- a\/)([^\r\n]+)/g;
    let m;
    while ((m = re.exec(val)) !== null) {
      const candidate = String(m[1] || '').trim();
      if (candidate) primary.push(candidate);
    }
  }
  const result = primary.length > 0 ? primary : fallback;
  const seen = new Set();
  return result.filter((item) => {
    if (!item || seen.has(item)) return false;
    seen.add(item);
    return true;
  });
}

export function createNdjsonProgressTracker() {
  let buffer = '';
  let sessionId = null;
  const filesRead = [];
  const filesEdited = [];
  const filesReadSet = new Set();
  const filesEditedSet = new Set();
  let lastTool = null;
  let toolCallsCount = 0;
  const seenCallIds = new Set();
  let lastTextRaw = '';
  let lastEventAt = null;

  const addFile = (list, set, value) => {
    if (!value || list.length >= 50 || set.has(value)) return;
    set.add(value);
    list.push(value);
  };

  const processEvent = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    lastEventAt = new Date().toISOString();
    const part = obj.part && typeof obj.part === 'object' && !Array.isArray(obj.part) ? obj.part : null;
    const sid =
      obj.sessionID ||
      obj.session_id ||
      part?.sessionID ||
      part?.session_id ||
      obj.sessionId ||
      part?.sessionId;
    if (typeof sid === 'string' && sid) sessionId = sid;

    const evType = String(obj.type ?? '').toLowerCase();
    const partType = String(part?.type ?? '').toLowerCase();
    const isToolEvent =
      evType === 'tool_use' ||
      evType === 'tool_call' ||
      evType === 'tool' ||
      partType === 'tool' ||
      partType === 'tool_use' ||
      partType === 'tool-use' ||
      partType === 'tool_call' ||
      partType === 'tool-call' ||
      ((evType === 'tool_result' || partType === 'tool_result') && false);

    if (isToolEvent) {
      const toolName = String(
        part?.tool || part?.name || obj.tool || obj.name || part?.toolName || obj.toolName || '',
      ).trim();
      if (toolName) {
        const input =
          part?.state?.input ??
          part?.input ??
          obj.input ??
          obj.args ??
          part?.args ??
          obj.arguments ??
          {};
        const status =
          part?.state?.status ||
          part?.status ||
          obj.status ||
          obj.state?.status ||
          'unknown';
        const ts =
          obj.timestamp ??
          part?.timestamp ??
          part?.state?.time?.start ??
          new Date().toISOString();
        const paths = extractProgressPaths(input);
        let target = paths[0] || '';
        if (!target) {
          if (typeof part?.state?.title === 'string') target = part.state.title.trim();
          else if (typeof obj.title === 'string') target = obj.title.trim();
          else if (input && typeof input === 'object') {
            const firstVal = Object.values(input).find((v) => typeof v === 'string' && v.trim());
            if (firstVal) target = firstVal.trim();
          }
        }
        lastTool = { name: toolName, target, status, timestamp: ts };

        const callId =
          part?.callID || part?.callId || obj.callID || obj.callId || part?.state?.callID || null;
        if (!callId || !seenCallIds.has(callId)) {
          if (callId) seenCallIds.add(callId);
          toolCallsCount += 1;
        }

        const lowerName = toolName.toLowerCase();
        if (PROGRESS_READ_TOOLS.has(lowerName)) {
          for (const p of paths) addFile(filesRead, filesReadSet, p);
        }
        if (PROGRESS_EDIT_TOOLS.has(lowerName)) {
          for (const p of paths) addFile(filesEdited, filesEditedSet, p);
        }
      }
      return;
    }

    if (
      evType === 'reasoning' ||
      evType === 'thinking' ||
      partType === 'reasoning' ||
      partType === 'thinking'
    ) {
      return;
    }

    if (evType === 'text' || partType === 'text') {
      let chunk = null;
      if (typeof part?.text === 'string') chunk = part.text;
      else if (typeof obj.text === 'string') chunk = obj.text;
      else if (typeof obj.content === 'string') chunk = obj.content;
      if (typeof chunk === 'string' && chunk.length > 0) {
        const cleaned = stripThinkingTags(chunk);
        if (cleaned) {
          lastTextRaw = (lastTextRaw + cleaned).slice(-4000);
        }
      }
    }
  };

  const processLine = (line) => {
    const trimmed = String(line ?? '').trim();
    if (!trimmed || !trimmed.startsWith('{')) return;
    try {
      const obj = JSON.parse(trimmed);
      processEvent(obj);
    } catch {
      // Ignore partial or non-JSON lines.
    }
  };

  function snapshot() {
    const trimmed = lastTextRaw.trim();
    return {
      session_id: sessionId,
      files_read: [...filesRead],
      files_edited: [...filesEdited],
      last_tool: lastTool ? { ...lastTool } : null,
      tool_calls_count: toolCallsCount,
      last_text: trimmed.slice(-400),
      last_event_at: lastEventAt,
    };
  }

  function push(chunk) {
    if (chunk === null || chunk === undefined) return snapshot();
    const text = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    buffer += text;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      processLine(line);
    }
    return snapshot();
  }

  function finish() {
    if (buffer.trim()) {
      processLine(buffer);
    }
    buffer = '';
    return snapshot();
  }

  return { push, finish, snapshot };
}

export function extractNdjsonProgress(stdout) {
  const tracker = createNdjsonProgressTracker();
  const text = typeof stdout === 'string' ? stdout : Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout ?? '');
  tracker.push(text);
  return tracker.finish();
}

function formatNdjsonProgressReport(progress) {
  if (!progress || typeof progress !== 'object') return 'No NDJSON progress captured.';
  const lines = [];
  if (progress.session_id) lines.push(`session_id: ${progress.session_id}`);
  if (progress.tool_calls_count) lines.push(`tool_calls: ${progress.tool_calls_count}`);
  if (Array.isArray(progress.files_read) && progress.files_read.length > 0) {
    lines.push(`files_read: ${progress.files_read.join(', ')}`);
  }
  if (Array.isArray(progress.files_edited) && progress.files_edited.length > 0) {
    lines.push(`files_edited: ${progress.files_edited.join(', ')}`);
  }
  if (progress.last_tool && progress.last_tool.name) {
    lines.push(
      `last_tool: ${progress.last_tool.name}${progress.last_tool.target ? ` -> ${progress.last_tool.target}` : ''} (${progress.last_tool.status || 'unknown'})`,
    );
  }
  if (progress.last_text) lines.push(`last_text: ${progress.last_text}`);
  return lines.length > 0 ? lines.join('\n') : 'No NDJSON progress captured.';
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

const ERROR_RULES = [
  {
    // Checked before the generic "limit exceeded" rate rule so "token limit"
    // and "context length limit exceeded" are classified as context overflow.
    category: 'context_length',
    re: /context length|context_length_exceeded|context window|maximum context|max tokens|token limit|prompt is too long|input is too long|too many tokens|\b200k\b/i,
  },
  {
    category: 'rate_limit_or_quota',
    re: /\b429\b|rate[ _-]?limit|quota exceeded|quota exhausted|insufficient quota|usage limit|too many requests|insufficient credit|out of credits?|\bcredits?\b|limit exceeded|provider\.go-active|provider\.free-limit|FreeLimitGoActiveError|FreeUsageLimitError|OpenCode Go is active|Switch to an OpenCode Go model/i,
  },
  {
    category: 'variant_unavailable',
    re: /variant unavailable|variant\s+["'`]?[\w.-]+["'`]?\s+(?:is\s+)?(?:not\s+available|unavailable|not\s+supported|unsupported)|unsupported variant|invalid variant/i,
  },
  {
    category: 'unavailable_or_offline',
    re: /\b50[234]\b|service unavailable|model not found|no[-_ ]route|offline|deprecated|unavailable|connection refused|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET|fetch failed|socket hang up|network error|timed out/i,
  },
];

export const FREE_TIER_COOLDOWN_FILENAME = '.free-tier-cooldown.json';
export const DEFAULT_FREE_TIER_COOLDOWN_MS = 30 * 60 * 1000;
export const MIN_FREE_TIER_COOLDOWN_MS = 60_000;
export const MAX_FREE_TIER_COOLDOWN_MS = 6 * 3600_000;

export function isFreeTier(tier) {
  if (!tier || typeof tier !== 'object') return false;
  if (tier.free === true) return true;
  return /^opencode\/.*-free(?:#|$)/i.test(String(tier.model || ''));
}

export function isFreeTierLimitError(text) {
  return /provider\.go-active|provider\.free-limit|FreeLimitGoActiveError|FreeUsageLimitError|OpenCode Go is active|Switch to an OpenCode Go model|free usage limit reached/i.test(
    String(text || ''),
  );
}

export function isGoActiveLimitError(text) {
  return /FreeLimitGoActiveError|provider\.go-active|OpenCode Go is active/i.test(String(text || ''));
}

function freeTierCooldownDisabled() {
  const v = process.env.OPENCODE_ROUTER_DISABLE_FREE_COOLDOWN;
  return v === '1' || v === 'true';
}

function freeTierCooldownPath(logDir) {
  if (typeof logDir !== 'string' || !logDir.trim()) return null;
  return path.join(logDir, FREE_TIER_COOLDOWN_FILENAME);
}

function normalizeConversationKey(key) {
  if (key === undefined || key === null) return 'global';
  const normalized = String(key).trim();
  return normalized || 'global';
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      /* ignore cleanup failure */
    }
    return false;
  }
}

function pruneConversationCooldowns(conversations, nowMs) {
  const pruned = {};
  if (!conversations || typeof conversations !== 'object' || Array.isArray(conversations)) return pruned;
  for (const [key, entry] of Object.entries(conversations)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const until = Number(entry.until);
    if (Number.isFinite(until) && until > nowMs) {
      pruned[key] = entry;
    }
  }
  return pruned;
}

function readCooldownRaw(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function readFreeTierCooldown(logDir, config = null, options = {}) {
  if (freeTierCooldownDisabled()) return null;
  const filePath = freeTierCooldownPath(logDir);
  if (!filePath) return null;
  let opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  if (Object.keys(opts).length === 0 && config && typeof config === 'object') {
    if (config.conversationKey !== undefined || config.conversation_key !== undefined) {
      opts = config;
    }
  }
  const rawConversationKey = normalizeConversationKey(
    opts.conversationKey ?? opts.conversation_key ?? config?.conversationKey ?? config?.conversation_key,
  );
  const conversationPaidTtlDisabled =
    config &&
    config.conversation_paid_ttl_sec !== undefined &&
    config.conversation_paid_ttl_sec !== null &&
    Number(config.conversation_paid_ttl_sec) === 0;
  const conversationKey = conversationPaidTtlDisabled ? 'global' : rawConversationKey;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (conversationKey !== 'global') {
      const convMap =
        parsed?.conversations && typeof parsed.conversations === 'object' && !Array.isArray(parsed.conversations)
          ? parsed.conversations
          : {};
      const entry = convMap[conversationKey];
      const until = Number(entry?.until);
      if (!Number.isFinite(until) || until <= 0) return null;
      return {
        until,
        until_iso:
          typeof entry?.until_iso === 'string' && entry.until_iso
            ? entry.until_iso
            : new Date(until).toISOString(),
        at: typeof entry?.at === 'string' ? entry.at : '',
        reason: typeof entry?.reason === 'string' ? entry.reason : '',
        is_go_active: entry?.is_go_active === true,
        conversation_key: conversationKey,
      };
    }
    let source = parsed;
    const topUntil = Number(parsed?.until);
    if (!Number.isFinite(topUntil) || topUntil <= 0) {
      const globalEntry = parsed?.conversations?.['global'];
      if (globalEntry && typeof globalEntry === 'object') source = globalEntry;
    }
    const until = Number(source?.until);
    if (!Number.isFinite(until) || until <= 0) return null;
    return {
      until,
      reason: typeof source?.reason === 'string' ? source.reason : '',
      duration_ms: Number(source?.duration_ms) || 0,
      retry_after_ms: source?.retry_after_ms ?? null,
      written_at: typeof source?.written_at === 'string' ? source.written_at : '',
    };
  } catch {
    return null;
  }
}

export function writeFreeTierCooldown(
  logDir,
  configOrOptions = {},
  reasonArg = undefined,
  optionsArg = undefined,
) {
  if (freeTierCooldownDisabled()) return null;
  const filePath = freeTierCooldownPath(logDir);
  if (!filePath) return null;

  const isNewStyle =
    typeof reasonArg === 'string' ||
    (optionsArg &&
      typeof optionsArg === 'object' &&
      !Array.isArray(optionsArg) &&
      Object.keys(optionsArg).length > 0);

  let config = null;
  let opts = {};
  if (isNewStyle) {
    config =
      configOrOptions && typeof configOrOptions === 'object' && !Array.isArray(configOrOptions)
        ? configOrOptions
        : null;
    opts =
      optionsArg && typeof optionsArg === 'object' && !Array.isArray(optionsArg) ? { ...optionsArg } : {};
    if (typeof reasonArg === 'string') opts.reason = reasonArg;
  } else {
    opts =
      configOrOptions && typeof configOrOptions === 'object' && !Array.isArray(configOrOptions)
        ? { ...configOrOptions }
        : {};
    if (reasonArg && typeof reasonArg === 'object' && !Array.isArray(reasonArg)) config = reasonArg;
  }

  const rawConversationKey = normalizeConversationKey(
    opts.conversationKey ?? opts.conversation_key ?? config?.conversationKey ?? config?.conversation_key,
  );
  const conversationPaidTtlDisabled =
    config &&
    config.conversation_paid_ttl_sec !== undefined &&
    config.conversation_paid_ttl_sec !== null &&
    Number(config.conversation_paid_ttl_sec) === 0;
  const conversationKey = conversationPaidTtlDisabled ? 'global' : rawConversationKey;
  const isGoActive = Boolean(opts.isGoActive ?? opts.is_go_active);
  const nowNum = Number(opts.now);
  const nowMs = Number.isFinite(nowNum) ? nowNum : Date.now();
  const reason = typeof opts.reason === 'string' ? opts.reason : '';
  const existingRaw = readCooldownRaw(filePath);
  const prunedConversations = pruneConversationCooldowns(existingRaw.conversations, nowMs);

  if (conversationKey !== 'global') {
    const configuredTtlSec = Number(config?.conversation_paid_ttl_sec);
    const ttlSec =
      Number.isFinite(configuredTtlSec) && configuredTtlSec > 0
        ? configuredTtlSec
        : DEFAULT_CONVERSATION_PAID_TTL_SEC;
    const ttlMs = Math.max(1, Math.floor(ttlSec * 1000));
    const newUntil = nowMs + ttlMs;
    const previous = prunedConversations[conversationKey];
    const existingUntil = Number(previous?.until);
    const hasExisting = Number.isFinite(existingUntil) && existingUntil > 0;
    const finalUntil = Math.max(hasExisting ? existingUntil : 0, newUntil);
    const preserveExisting = hasExisting && existingUntil > newUntil;
    const entry = {
      until: finalUntil,
      until_iso: new Date(finalUntil).toISOString(),
      at:
        preserveExisting && typeof previous?.at === 'string'
          ? previous.at
          : new Date(nowMs).toISOString(),
      reason: preserveExisting
        ? typeof previous?.reason === 'string'
          ? previous.reason
          : ''
        : reason.slice(0, 240),
      is_go_active: preserveExisting ? previous?.is_go_active === true : isGoActive,
    };
    const conversations = pruneConversationCooldowns(
      { ...prunedConversations, [conversationKey]: entry },
      nowMs,
    );
    const payload = { ...existingRaw, conversations };
    if (!writeJsonAtomic(filePath, payload)) return null;
    return { ...payload, ...entry, conversation_key: conversationKey };
  }

  const retryNum = Number(opts.retryAfterMs);
  const hasRetry = Number.isFinite(retryNum) && retryNum > 0;
  let explicitDurationMs = opts.durationMs;
  if (
    (explicitDurationMs === null || explicitDurationMs === undefined) &&
    isGoActive &&
    config?.free_tier_go_active_cooldown_sec !== undefined
  ) {
    const goActiveSec = clampNumberRange(
      config.free_tier_go_active_cooldown_sec,
      60,
      86400,
      DEFAULT_FREE_TIER_GO_ACTIVE_COOLDOWN_SEC,
    );
    explicitDurationMs = goActiveSec * 1000;
  }
  let defaultCooldownMs = opts.defaultCooldownMs;
  if (defaultCooldownMs === undefined && config?.free_tier_cooldown_sec !== undefined) {
    const normalSec = clampNumberRange(
      config.free_tier_cooldown_sec,
      60,
      86400,
      DEFAULT_FREE_TIER_COOLDOWN_SEC,
    );
    defaultCooldownMs = normalSec * 1000;
  }
  if (defaultCooldownMs === undefined) defaultCooldownMs = DEFAULT_FREE_TIER_COOLDOWN_MS;
  const explicitNum = Number(explicitDurationMs);
  const defaultNum = Number(defaultCooldownMs);
  const MAX_GO_ACTIVE_COOLDOWN_MS = 86400_000;
  let durationMs;
  if (Number.isFinite(explicitNum) && explicitNum > 0) {
    durationMs = Math.min(
      MAX_GO_ACTIVE_COOLDOWN_MS,
      Math.max(MIN_FREE_TIER_COOLDOWN_MS, Math.floor(explicitNum)),
    );
  } else if (hasRetry) {
    durationMs = Math.min(MAX_FREE_TIER_COOLDOWN_MS, Math.max(MIN_FREE_TIER_COOLDOWN_MS, Math.floor(retryNum)));
  } else if (Number.isFinite(defaultNum) && defaultNum > 0) {
    durationMs = Math.min(MAX_GO_ACTIVE_COOLDOWN_MS, Math.max(MIN_FREE_TIER_COOLDOWN_MS, Math.floor(defaultNum)));
  } else {
    durationMs = DEFAULT_FREE_TIER_COOLDOWN_MS;
  }
  const newUntil = nowMs + durationMs;
  let existing = null;
  const existingUntilRaw = Number(existingRaw?.until);
  if (Number.isFinite(existingUntilRaw) && existingUntilRaw > 0) {
    existing = {
      until: existingUntilRaw,
      reason: typeof existingRaw?.reason === 'string' ? existingRaw.reason : '',
      duration_ms: Number(existingRaw?.duration_ms) || 0,
      retry_after_ms: existingRaw?.retry_after_ms ?? null,
    };
  }
  const existingUntil = existing ? existing.until : 0;
  const finalUntil = Math.max(existingUntil || 0, newUntil);
  const preserveExisting = existingUntil > newUntil;
  const payload = {
    until: finalUntil,
    reason: preserveExisting
      ? existing.reason
      : typeof reason === 'string'
        ? reason.slice(0, 240)
        : '',
    duration_ms: preserveExisting ? existing.duration_ms || durationMs : durationMs,
    retry_after_ms: preserveExisting
      ? existing.retry_after_ms
      : hasRetry
        ? Math.floor(retryNum)
        : null,
    written_at: new Date(nowMs).toISOString(),
  };
  if (Object.keys(prunedConversations).length > 0) {
    payload.conversations = prunedConversations;
  }
  if (!writeJsonAtomic(filePath, payload)) return null;
  return payload;
}

export const VARIANT_UNAVAILABLE_CACHE_FILENAME = '.variant-unavailable-cache.json';
const variantUnavailableMemoryCache = new Map();

function variantUnavailableCachePath(logDir) {
  if (typeof logDir !== 'string' || !logDir.trim()) return null;
  return path.join(logDir, VARIANT_UNAVAILABLE_CACHE_FILENAME);
}

function variantCacheExpiry(value) {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const candidates = [value.until, value.expires_at, value.expires_at_ms, value.until_ms];
    for (const candidate of candidates) {
      const n = Number(candidate);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 0;
}

function readVariantUnavailableCache(logDir, nowMs) {
  const filePath = variantUnavailableCachePath(logDir);
  const memoryKey = filePath || '__memory__';
  let rawEntries = {};
  if (filePath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) {
          rawEntries = parsed.entries;
        } else if (parsed.models && typeof parsed.models === 'object' && !Array.isArray(parsed.models)) {
          rawEntries = parsed.models;
        } else {
          rawEntries = parsed;
        }
      }
    } catch {
      const mem = variantUnavailableMemoryCache.get(memoryKey);
      if (mem && typeof mem === 'object') rawEntries = mem;
    }
  } else {
    const mem = variantUnavailableMemoryCache.get(memoryKey);
    if (mem && typeof mem === 'object') rawEntries = mem;
  }
  const active = {};
  for (const [spec, value] of Object.entries(rawEntries || {})) {
    const expiry = variantCacheExpiry(value);
    if (Number.isFinite(expiry) && expiry > nowMs) active[spec] = expiry;
  }
  variantUnavailableMemoryCache.set(memoryKey, active);
  return active;
}

function isVariantUnavailableCached(logDir, modelSpec, nowMs, ttlSec) {
  if (!modelSpec) return false;
  const configuredTtl = Number(ttlSec);
  if (Number.isFinite(configuredTtl) && configuredTtl === 0) return false;
  const entries = readVariantUnavailableCache(logDir, nowMs);
  return Boolean(entries[modelSpec] && entries[modelSpec] > nowMs);
}

function recordVariantUnavailableCache(logDir, modelSpec, nowMs, ttlSec) {
  if (!modelSpec) return;
  const spec = String(modelSpec);
  const configuredTtl = Number(ttlSec);
  if (Number.isFinite(configuredTtl) && configuredTtl === 0) return;
  const effectiveTtlSec =
    Number.isFinite(configuredTtl) && configuredTtl > 0
      ? configuredTtl
      : DEFAULT_VARIANT_UNAVAILABLE_TTL_SEC;
  const expiry = nowMs + Math.max(1, Math.floor(effectiveTtlSec * 1000));
  const filePath = variantUnavailableCachePath(logDir);
  const memoryKey = filePath || '__memory__';
  const entries = readVariantUnavailableCache(logDir, nowMs);
  entries[spec] = expiry;
  variantUnavailableMemoryCache.set(memoryKey, entries);
  if (!filePath) return;
  const payload = {
    entries: Object.fromEntries(
      Object.entries(entries).map(([key, until]) => [
        key,
        { until, until_iso: new Date(until).toISOString() },
      ]),
    ),
  };
  writeJsonAtomic(filePath, payload);
}

function buildReason(category, match, haystack, errText, stderr, stdout, exitCode) {
  let snippet = '';
  if (match) {
    const needle = match[0].toLowerCase();
    const lines = haystack.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    snippet = lines.find((l) => l.toLowerCase().includes(needle)) || '';
  }
  if (!snippet) {
    snippet = firstLine(errText) || firstLine(stderr) || firstLine(stdout);
  }
  snippet = snippet.replace(/\s+/g, ' ').trim();
  if (snippet.length > 220) snippet = `${snippet.slice(0, 217)}...`;
  if (!snippet) snippet = `exit code ${exitCode === undefined || exitCode === null ? '?' : exitCode}`;
  if (category === 'unknown') {
    return `unclassified failure (exit ${exitCode === undefined || exitCode === null ? '?' : exitCode}): ${snippet}`;
  }
  return snippet;
}

/**
 * Detects fallback-worthy failures.
 * Returns { shouldFallback, category, reason }.
 */
export function classifyError(exitCode, parsedError, stderr = '', stdout = '', execResult = null) {
  let code = Number(exitCode);
  let parsedErr = parsedError;
  let errOut = stderr;
  let out = stdout;
  let result = execResult;
  if (exitCode && typeof exitCode === 'object' && !Array.isArray(exitCode)) {
    result = exitCode;
    code = Number(exitCode.exitCode ?? exitCode.exit_code ?? 124);
    parsedErr = parsedError ?? exitCode.error ?? exitCode.stderr ?? '';
    if (!stderr) errOut = exitCode.stderr ?? '';
    if (!stdout) out = exitCode.stdout ?? '';
  } else if (stderr && typeof stderr === 'object' && !Array.isArray(stderr)) {
    result = stderr;
    if (typeof parsedErr === 'string' || parsedErr === null || parsedErr === undefined) {
      const innerErr = parsedErr ?? stderr.error ?? '';
      parsedErr = innerErr;
    }
    errOut = stderr.stderr ?? '';
    out = stdout || stderr.stdout || '';
  }
  const errText = typeof parsedErr === 'string' ? parsedErr : extractErrorMessage(parsedErr);
  if (result && (result.idleTimedOut === true || result.idle_timed_out === true)) {
    return {
      shouldFallback: true,
      retryable: true,
      category: 'idle_timeout',
      reason: `process idle timeout (exit ${Number.isFinite(code) ? code : '?'})`,
    };
  }
  const stderrText = typeof errOut === 'string' ? errOut : '';
  const stdoutText = typeof out === 'string' ? out : '';
  if (code === 0 && !errText.trim()) {
    return { shouldFallback: false, category: 'none', reason: 'exit code 0' };
  }
  const haystack = [errText, stderrText || '', stdoutText || ''].filter((s) => s !== '').join('\n');
  for (const rule of ERROR_RULES) {
    const match = rule.re.exec(haystack);
    if (match) {
      return {
        shouldFallback: true,
        retryable: false,
        category: rule.category,
        reason: buildReason(rule.category, match, haystack, errText, stderrText, stdoutText, code),
      };
    }
  }
  return {
    shouldFallback: false,
    retryable: false,
    category: 'unknown',
    reason: buildReason('unknown', null, haystack, errText, stderrText, stdoutText, code),
  };
}

// ---------------------------------------------------------------------------
// Hot server detection
// ---------------------------------------------------------------------------

/** HTTP reachability probe that bypasses proxies (node:http ignores env proxies). */
export function probeUrl(url, timeoutMs = SERVER_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      resolve(false);
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    let req = null;
    const timer = setTimeout(() => {
      done(false);
      try {
        req?.destroy();
      } catch {
        /* ignore */
      }
    }, clampPositiveInt(timeoutMs, SERVER_PROBE_TIMEOUT_MS));
    if (timer.unref) timer.unref();

    function done(ok) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    }

    try {
      req = mod.get(
        parsed,
        { timeout: timeoutMs, headers: { connection: 'close' } },
        (res) => {
          res.resume();
          done(true);
        },
      );
      req.on('timeout', () => {
        done(false);
        try {
          req.destroy();
        } catch {
          /* ignore */
        }
      });
      req.on('error', () => done(false));
    } catch {
      done(false);
    }
  });
}

// ---------------------------------------------------------------------------
// Shell command execution (git / verify / service status / version)
// ---------------------------------------------------------------------------

function killProcessGroup(child) {
  if (!child) return;
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // fall through to child.kill
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* ignore */
  }
}

/** Default shell executor used for git inspection, verify_command and status probes. */
export function execShellCommand(command, options = {}) {
  const { cwd = process.cwd(), timeoutSec = 60, env = {}, signal = null } = options;
  if (signal?.aborted) {
    return Promise.resolve({
      exitCode: 130,
      stdout: '',
      stderr: 'Aborted',
      timedOut: false,
      aborted: true,
      durationMs: 0,
    });
  }
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer = null;
    let killTimer = null;
    let abortHandler = null;
    let child; // eslint-disable-line prefer-const

    const isWin = process.platform === 'win32';
    const childEnv = buildChildEnv(env);
    const stdio = ['ignore', 'pipe', 'pipe'];
    try {
      child = isWin
        ? spawn(String(command), {
            cwd,
            env: childEnv,
            stdio,
            shell: true,
            windowsHide: true,
          })
        : spawn('/bin/sh', ['-c', String(command)], {
            cwd,
            env: childEnv,
            stdio,
            detached: true,
          });
    } catch (err) {
      resolve({
        exitCode: 127,
        stdout: '',
        stderr: `spawn error: ${err?.message || err}`,
        timedOut: false,
        aborted: false,
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (abortHandler && signal) {
        try {
          signal.removeEventListener('abort', abortHandler);
        } catch {
          /* ignore */
        }
        abortHandler = null;
      }
      let exitCode = code;
      if (aborted) exitCode = 130;
      else if (timedOut) exitCode = 124;
      else if (code === null || code === undefined) exitCode = 1;
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
        aborted,
        durationMs: Date.now() - startedAt,
      });
    };

    if (signal && typeof signal.addEventListener === 'function') {
      abortHandler = () => {
        if (settled) return;
        aborted = true;
        killProcessGroup(child);
        killTimer = setTimeout(() => finish(130), 300);
        if (killTimer.unref) killTimer.unref();
      };
      signal.addEventListener('abort', abortHandler, { once: true });
      if (signal.aborted) abortHandler();
    }

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      stderr += `${stderr ? '\n' : ''}spawn error: ${err?.message || err}`;
      finish(127);
    });
    child.on('close', (code) => finish(code));

    const ms = Math.max(10, (Number(timeoutSec) > 0 ? Number(timeoutSec) : 60) * 1000);
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killProcessGroup(child);
      killTimer = setTimeout(() => finish(124), 300);
      if (killTimer.unref) killTimer.unref();
    }, ms);
  });
}

function parseServiceStatusUrl(text) {
  const clean = stripAnsi(text);
  const lines = clean.split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/https?:\/\/[^\s"'<>]+/);
    if (match) return match[0].replace(/[),.;]+$/, '');
  }
  return null;
}

/**
 * Sanitizes hot-server info for logs/status/returned JSON (never exposes passwords).
 */
export function sanitizeServerInfo(server) {
  return {
    online: Boolean(server?.online),
    url: server?.url ?? null,
    mode: server?.mode || 'standalone',
  };
}

function readWarmServerState(logDir) {
  try {
    const raw = fs.readFileSync(path.join(logDir, 'warm-server.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // missing or invalid state is non-fatal
  }
  return null;
}

/**
 * Detects whether a hot OpenCode server is available.
 *  1. custom `config.opencode_server_url` reachable -> custom-server
 *  2. `opencode service status` prints an http:// URL -> background-service
 *  3. warm server (saved auth state or auto-start) -> warm-server
 *  4. otherwise -> standalone
 */
export async function detectHotServer(config, deps = {}) {
  const probe = deps.probeUrl || probeUrl;
  const exec = deps.execCommand || execShellCommand;
  const env = deps.env || {};
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const logDirRaw =
    typeof config?.log_dir === 'string' && config.log_dir.trim()
      ? config.log_dir
      : DEFAULT_LOG_DIR;
  const logDir = path.resolve(expandHome(logDirRaw));

  const customUrl = config?.opencode_server_url;
  if (typeof customUrl === 'string' && customUrl.trim()) {
    let reachable = false;
    try {
      reachable = Boolean(await probe(customUrl.trim(), SERVER_PROBE_TIMEOUT_MS));
    } catch {
      reachable = false;
    }
    if (reachable) {
      return { online: true, url: customUrl.trim(), mode: 'custom-server' };
    }
  }

  try {
    const res = await exec('opencode service status', {
      timeoutSec: SERVICE_STATUS_TIMEOUT_MS / 1000,
      env,
    });
    const combined = `${res?.stdout || ''}\n${res?.stderr || ''}`;
    const url = parseServiceStatusUrl(combined);
    if (url) {
      return { online: true, url, mode: 'background-service' };
    }
  } catch {
    // ignore; continue to warm server / standalone
  }

  const warmRaw =
    config?.warm_server && typeof config.warm_server === 'object' && !Array.isArray(config.warm_server)
      ? config.warm_server
      : {};
  const warmEnabled = warmRaw.enabled !== false;
  const warmAutoStart = warmRaw.auto_start !== false;
  const warmHost =
    typeof warmRaw.host === 'string' && warmRaw.host.trim()
      ? warmRaw.host.trim()
      : DEFAULT_WARM_SERVER.host;
  const warmPort = clampPositiveInt(warmRaw.port, DEFAULT_WARM_SERVER.port);
  const startupTimeoutMs = clampPositiveInt(
    warmRaw.startup_timeout_ms,
    DEFAULT_WARM_SERVER.startup_timeout_ms,
  );
  const warmUrl = `http://${warmHost}:${warmPort}`;
  const warmDisabledByEnv = parseEnvFlag(process.env.OPENCODE_ROUTER_DISABLE_WARM_SERVER) === true;

  if (warmEnabled && !warmDisabledByEnv) {
    const saved = readWarmServerState(logDir);
    const hasSavedAuth =
      saved &&
      typeof saved === 'object' &&
      saved.url === warmUrl &&
      typeof saved.password === 'string' &&
      saved.password.length > 0;

    let reachable = false;
    try {
      reachable = Boolean(await probe(warmUrl, SERVER_PROBE_TIMEOUT_MS));
    } catch {
      reachable = false;
    }

    if (reachable && (deps.probeUrl || hasSavedAuth)) {
      return {
        online: true,
        url: warmUrl,
        mode: 'warm-server',
        password: saved?.password || null,
      };
    }

    const spawnWarm =
      typeof deps.spawnWarmServer === 'function'
        ? deps.spawnWarmServer
        : typeof deps.spawn === 'function'
          ? deps.spawn
          : null;
    const canAutoStartWarm =
      warmAutoStart && (spawnWarm || (!deps.execCommand && !deps.probeUrl));

    if (!reachable && canAutoStartWarm) {
      try {
        const spawnFn = spawnWarm || spawn;
        const password = crypto.randomBytes(24).toString('base64url');
        const child = spawnFn(
          'opencode',
          ['serve', '--hostname', warmHost, '--port', String(warmPort)],
          {
            detached: true,
            stdio: 'ignore',
            env: buildChildEnv({
              ...env,
              OPENCODE_SERVER_PASSWORD: password,
              OPENCODE_PASSWORD: password,
            }),
          },
        );
        try {
          child?.unref?.();
        } catch {
          /* ignore */
        }
        try {
          child?.on?.('error', () => {});
        } catch {
          /* ignore */
        }

        let elapsed = 0;
        while (elapsed < startupTimeoutMs) {
          const step = Math.min(150, Math.max(1, startupTimeoutMs - elapsed));
          await wait(step);
          elapsed += step;
          let ready = false;
          try {
            ready = Boolean(await probe(warmUrl, SERVER_PROBE_TIMEOUT_MS));
          } catch {
            ready = false;
          }
          if (ready) {
            try {
              fs.mkdirSync(logDir, { recursive: true });
              const statePath = path.join(logDir, 'warm-server.json');
              fs.writeFileSync(
                statePath,
                JSON.stringify(
                  {
                    url: warmUrl,
                    pid: child?.pid ?? null,
                    password,
                    started_at: new Date().toISOString(),
                  },
                  null,
                  2,
                ),
                { encoding: 'utf8', mode: 0o600 },
              );
              try {
                fs.chmodSync(statePath, 0o600);
              } catch {
                /* non-fatal */
              }
            } catch {
              /* non-fatal */
            }
            return { online: true, url: warmUrl, mode: 'warm-server', password };
          }
        }
      } catch {
        // warm server auto-start failure is non-fatal
      }
    }
  }

  return { online: false, url: null, mode: 'standalone' };
}

// ---------------------------------------------------------------------------
// OpenCode process runner
// ---------------------------------------------------------------------------

/**
 * Spawns the local `opencode` CLI with stdin ignored and a hard timeout that
 * SIGKILLs the whole process group.
 */
export function runOpenCodeProcess(payload = {}, deps = {}) {
  const {
    args = [],
    cwd = process.cwd(),
    timeoutSec = 300,
    env = {},
    idleTimeoutSec = 0,
    signal = null,
    onProgress = null,
    onSpawn = null,
    onExit = null,
  } = payload;
  const spawnFn = deps.spawn || spawn;
  const nowFn = deps.now || (() => Date.now());
  const tracker = createNdjsonProgressTracker();

  if (signal?.aborted) {
    return Promise.resolve({
      exitCode: 130,
      stdout: '',
      stderr: 'Aborted',
      timedOut: false,
      idleTimedOut: false,
      aborted: true,
      durationMs: 0,
      progress: tracker.snapshot(),
    });
  }

  return new Promise((resolve) => {
    const startedAt = nowFn();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let idleTimedOut = false;
    let aborted = false;
    let settled = false;
    let timer = null;
    let idleTimer = null;
    let killTimer = null;
    let child; // eslint-disable-line prefer-const
    let abortHandler = null;

    try {
      child = spawnFn('opencode', args, {
        cwd,
        env: buildChildEnv(env),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (err) {
      resolve({
        exitCode: 127,
        stdout: '',
        stderr: `Failed to spawn opencode: ${err?.message || err}`,
        timedOut: false,
        idleTimedOut: false,
        aborted: false,
        durationMs: Math.max(0, nowFn() - startedAt),
        progress: tracker.snapshot(),
      });
      return;
    }

    if (typeof onSpawn === 'function') {
      try {
        onSpawn(child?.pid ?? null);
      } catch {
        /* non-fatal */
      }
    }

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);
      if (killTimer) clearTimeout(killTimer);
      if (abortHandler && signal) {
        try {
          signal.removeEventListener('abort', abortHandler);
        } catch {
          /* ignore */
        }
        abortHandler = null;
      }
      if (typeof onExit === 'function') {
        try {
          onExit();
        } catch {
          /* non-fatal */
        }
      }
      let exitCode = code;
      if (aborted) exitCode = 130;
      else if (timedOut) exitCode = 124;
      else if (code === null || code === undefined) exitCode = 1;
      const finalProgress = tracker.finish();
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
        idleTimedOut,
        aborted,
        durationMs: Math.max(0, nowFn() - startedAt),
        progress: finalProgress,
      });
    };

    const idleTimeoutMs =
      Number(idleTimeoutSec) > 0 ? Math.max(10, Math.round(Number(idleTimeoutSec) * 1000)) : 0;
    const resetIdleTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (idleTimeoutMs <= 0 || settled) return;
      idleTimer = setTimeout(() => {
        if (settled) return;
        idleTimedOut = true;
        timedOut = true;
        killProcessGroup(child);
        killTimer = setTimeout(() => finish(124), 300);
        if (killTimer.unref) killTimer.unref();
      }, idleTimeoutMs);
    };

    abortHandler = () => {
      if (settled) return;
      aborted = true;
      killProcessGroup(child);
      killTimer = setTimeout(() => finish(130), 300);
      if (killTimer.unref) killTimer.unref();
    };

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
      resetIdleTimer();
      const snapshot = tracker.push(chunk);
      if (typeof onProgress === 'function') {
        try {
          onProgress(snapshot);
        } catch {
          /* ignore callback errors */
        }
      }
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
      resetIdleTimer();
    });
    child.on('error', (err) => {
      stderr += `${stderr ? '\n' : ''}spawn error: ${err?.message || err}`;
      finish(127);
    });
    child.on('close', (code) => finish(code));

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', abortHandler, { once: true });
      if (signal.aborted) abortHandler();
    }

    const ms = Math.max(10, (Number(timeoutSec) > 0 ? Number(timeoutSec) : 300) * 1000);
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killProcessGroup(child);
      killTimer = setTimeout(() => finish(124), 300);
      if (killTimer.unref) killTimer.unref();
    }, ms);

    resetIdleTimer();
  });
}

function toResultText(value) {
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return typeof value === 'string' ? value : String(value);
}

/** Normalizes both camelCase and snake_case synthetic process results. */
function normalizeExecResult(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const timedOut = Boolean(r.timedOut ?? r.timed_out);
  const idleTimedOut = Boolean(r.idleTimedOut ?? r.idle_timed_out);
  const aborted = Boolean(r.aborted);
  let exitCode = r.exitCode ?? r.exit_code ?? r.code;
  if (exitCode === null || exitCode === undefined) exitCode = timedOut ? 124 : 0;
  else exitCode = Number(exitCode);
  if (!Number.isFinite(exitCode)) exitCode = timedOut ? 124 : 1;
  const duration = Number(r.durationMs ?? r.duration_ms ?? 0);
  const stdout = toResultText(r.stdout);
  const rawProgress = r.progress && typeof r.progress === 'object' && !Array.isArray(r.progress)
    ? r.progress
    : null;
  const progress = rawProgress
    ? {
        ...rawProgress,
        files_read: Array.isArray(rawProgress.files_read) ? [...rawProgress.files_read] : [],
        files_edited: Array.isArray(rawProgress.files_edited) ? [...rawProgress.files_edited] : [],
        last_tool: rawProgress.last_tool ? { ...rawProgress.last_tool } : null,
      }
    : extractNdjsonProgress(stdout);
  return {
    exitCode,
    stdout,
    stderr: toResultText(r.stderr),
    timedOut,
    idleTimedOut,
    aborted,
    durationMs: Number.isFinite(duration) && duration >= 0 ? duration : 0,
    progress,
  };
}

/**
 * Generic process runner with stdin ignored and a hard timeout that SIGKILLs
 * the whole detached process group. Useful for direct callers/tests too.
 * Signature: runProcess(command, args, options) -> { exitCode, stdout, stderr, timedOut, durationMs }
 */
export function runProcess(command, args = [], options = {}, deps = {}) {
  if (command && typeof command === 'object' && !Array.isArray(command)) {
    const payload = command;
    const extraOptions =
      args && !Array.isArray(args) && typeof args === 'object' ? args : options;
    const extraDeps =
      args && !Array.isArray(args) && typeof args === 'object' ? options : deps;
    return runProcess(
      payload.command || 'opencode',
      Array.isArray(payload.args) ? payload.args : [],
      {
        cwd: payload.cwd,
        env: payload.env,
        timeoutMs: payload.timeoutMs,
        timeoutSec: payload.timeoutSec,
        detached: payload.detached,
        signal: payload.signal,
        ...(extraOptions && typeof extraOptions === 'object' ? extraOptions : {}),
      },
      extraDeps && typeof extraDeps === 'object' ? extraDeps : {},
    );
  }

  let actualArgs = args;
  let actualOptions = options;
  let actualDeps = deps;
  if (args && !Array.isArray(args) && typeof args === 'object') {
    actualDeps = options && typeof options === 'object' ? options : deps;
    actualOptions = args;
    actualArgs = Array.isArray(actualOptions.args) ? actualOptions.args : [];
  }
  const opts = actualOptions && typeof actualOptions === 'object' ? actualOptions : {};
  const spawnFn = actualDeps?.spawn || opts.spawn || spawn;
  const cwd = opts.cwd || process.cwd();
  const env = buildChildEnv(opts.env || {});
  const stdio = ['ignore', 'pipe', 'pipe'];
  const signal = opts.signal || null;
  const msRaw = Number(opts.timeoutMs);
  const secRaw = Number(opts.timeoutSec);
  const timeoutMs =
    Number.isFinite(msRaw) && msRaw > 0
      ? Math.max(10, Math.round(msRaw))
      : Number.isFinite(secRaw) && secRaw > 0
        ? Math.max(10, Math.round(secRaw * 1000))
        : 0;
  const detached = opts.detached !== undefined ? Boolean(opts.detached) : process.platform !== 'win32';

  if (signal?.aborted) {
    return Promise.resolve({
      exitCode: 130,
      stdout: '',
      stderr: 'Aborted',
      timedOut: false,
      aborted: true,
      durationMs: 0,
      duration_ms: 0,
    });
  }

  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer = null;
    let killTimer = null;
    let abortHandler = null;
    let child;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (abortHandler && signal) {
        try {
          signal.removeEventListener('abort', abortHandler);
        } catch {
          /* ignore */
        }
        abortHandler = null;
      }
      let exitCode = code;
      if (aborted) exitCode = 130;
      else if (timedOut) exitCode = 124;
      else if (exitCode === null || exitCode === undefined) exitCode = 1;
      const durationMs = Math.max(0, Date.now() - startedAt);
      resolve({ exitCode, stdout, stderr, timedOut, aborted, durationMs, duration_ms: durationMs });
    };

    try {
      child = spawnFn(String(command), Array.isArray(actualArgs) ? actualArgs : [], {
        cwd,
        env,
        stdio,
        detached,
      });
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedAt);
      resolve({
        exitCode: 127,
        stdout: '',
        stderr: `spawn error: ${err?.message || err}`,
        timedOut: false,
        aborted: false,
        durationMs,
        duration_ms: durationMs,
      });
      return;
    }

    abortHandler = () => {
      if (settled) return;
      aborted = true;
      killProcessGroup(child);
      killTimer = setTimeout(() => finish(130), 300);
      if (killTimer.unref) killTimer.unref();
    };

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      stderr += `${stderr ? '\n' : ''}spawn error: ${err?.message || err}`;
      finish(127);
    });
    child.on('close', (code) => finish(code));

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', abortHandler, { once: true });
      if (signal.aborted) abortHandler();
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        killProcessGroup(child);
        killTimer = setTimeout(() => finish(124), 500);
        if (killTimer.unref) killTimer.unref();
      }, timeoutMs);
    }
  });
}

function normalizeVersionResult(raw) {
  if (raw === null || raw === undefined) return { version: 'unavailable', available: false };
  if (typeof raw === 'string') {
    const line = firstLine(raw);
    return { version: line || 'unavailable', available: Boolean(line) };
  }
  if (typeof raw === 'object') {
    if (typeof raw.version === 'string' && raw.version.trim()) {
      return { version: raw.version.trim(), available: raw.ok === false ? false : true };
    }
    if (typeof raw.opencode_version === 'string' && raw.opencode_version.trim()) {
      return {
        version: raw.opencode_version.trim(),
        available: raw.opencode_connected === false ? false : true,
      };
    }
    const timedOut = Boolean(raw.timedOut ?? raw.timed_out);
    if (timedOut) return { version: 'unavailable (timeout)', available: false };
    const out = firstLine(`${raw.stdout || ''}\n${raw.stderr || ''}`);
    const code = raw.exitCode ?? raw.exit_code;
    if (out) {
      return {
        version: out,
        available: code === undefined || code === null || Number(code) === 0,
      };
    }
    if (raw.ok === true) return { version: 'available', available: true };
  }
  return { version: 'unavailable', available: false };
}

// ---------------------------------------------------------------------------
// Logging and truncation
// ---------------------------------------------------------------------------

/**
 * Writes a timestamped full-detail log (request metadata, every model attempt,
 * full raw stdout and stderr) and returns the absolute log path.
 */
export function writeFullLog(logDir, toolName, payload = {}) {
  const dir = path.resolve(expandHome(logDir || DEFAULT_LOG_DIR));
  fs.mkdirSync(dir, { recursive: true });
  const date = new Date();
  const stamp = date.toISOString().replace(/[:.]/g, '-');
  const safeTool = String(toolName || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
  const rand = crypto.randomBytes(4).toString('hex');
  const logPath = path.resolve(dir, `${stamp}-${safeTool}-${rand}.log`);

  const out = [];
  out.push('# opencode-router full log');
  out.push(`tool: ${toolName}`);
  out.push(`timestamp: ${date.toISOString()}`);
  if (payload.duration_ms !== undefined) out.push(`duration_ms: ${payload.duration_ms}`);

  if (payload.metadata !== undefined) {
    out.push('\n## request metadata');
    out.push(typeof payload.metadata === 'string' ? payload.metadata : JSON.stringify(payload.metadata, null, 2));
  }
  if (payload.request !== undefined) {
    out.push('\n## request / prompt');
    out.push(typeof payload.request === 'string' ? payload.request : JSON.stringify(payload.request, null, 2));
  }

  const attempts = Array.isArray(payload.attempts) ? payload.attempts : [];
  if (attempts.length > 0) {
    out.push(`\n## model attempts (${attempts.length})`);
    attempts.forEach((attempt, index) => {
      out.push(`\n--- attempt ${index + 1} ---`);
      const meta = { ...attempt };
      const rawOut = meta.stdout ?? '';
      const rawErr = meta.stderr ?? '';
      delete meta.stdout;
      delete meta.stderr;
      out.push(JSON.stringify(meta, null, 2));
      out.push(`raw stdout:\n${rawOut}`);
      out.push(`raw stderr:\n${rawErr}`);
    });
  }

  if (payload.extra !== undefined) {
    out.push('\n## extra details');
    out.push(typeof payload.extra === 'string' ? payload.extra : JSON.stringify(payload.extra, null, 2));
  }
  if (payload.stdout !== undefined || payload.stderr !== undefined) {
    out.push('\n## full raw stdout (final)');
    out.push(payload.stdout ?? '');
    out.push('\n## full raw stderr (final)');
    out.push(payload.stderr ?? '');
  }

  fs.writeFileSync(logPath, out.join('\n'), 'utf8');
  return logPath;
}

/**
 * Strictly caps output to `maxChars` characters. When truncated, reserves the
 * suffix budget inside `maxChars` and appends a pointer to the full log.
 */
export function truncateOutput(text, maxChars, logPath) {
  const str = String(text ?? '');
  const rawLimit = Number(maxChars);
  const limit =
    maxChars === null || maxChars === undefined || maxChars === '' || !Number.isFinite(rawLimit)
      ? DEFAULT_MAX_OUTPUT_CHARS
      : Math.max(0, Math.floor(rawLimit));
  if (limit <= 0) return '';
  if (str.length <= limit) return str;

  const pointer = logPath === undefined || logPath === null || logPath === '' ? 'n/a' : String(logPath);
  const suffix = `\n...[truncated, full log: ${pointer}]`;
  if (suffix.length >= limit) {
    const shortSuffix = '\n...[truncated]';
    if (shortSuffix.length < limit) {
      return str.slice(0, limit - shortSuffix.length) + shortSuffix;
    }
    return str.slice(0, limit);
  }

  const headBudget = limit - suffix.length;
  let head = str.slice(0, headBudget);
  // Avoid splitting a surrogate pair at the cut point.
  if (head.length > 0) {
    const last = head.charCodeAt(head.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  }
  return head + suffix;
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

function formatListOrNone(items, emptyText) {
  return items.length ? items.map((item) => `- ${item}`).join('\n') : `- ${emptyText}`;
}

function buildExplorePrompt({ workspaceDir, question, targetPaths }) {
  return [
    'You are the L1 read-only exploration worker in a hierarchical coding router.',
    `Workspace: ${workspaceDir}`,
    '',
    '## Question',
    question,
    '',
    '## Target paths (optional scope; scan the wider workspace only if needed)',
    formatListOrNone(targetPaths, '(none specified; search the workspace as needed)'),
    '',
    '## Rules',
    '- READ-ONLY: do not create, edit, delete, or move any file, and do not run commands that modify the workspace.',
    '- Scan only what is needed to answer the question; follow imports only when required.',
    '- Output ONLY: (1) key file paths with line ranges (for example path/to/file.ext:12-48), and (2) a concise summary of the core logic relevant to the question.',
    '- Do NOT dump full file contents. Short snippets (at most 3 lines each) are allowed only when essential.',
    '- MANDATORY large-file rule: for large files (>100KB logs, JSONL, JSON dumps, SQLite/DB files, minified bundles), NEVER read them sequentially in chunks with read. Instead use read-only shell/script commands (rg, head/tail, wc -l, jq, python3 -c, node -e, sqlite3) to extract only the relevant information.',
    '- Be concise: target under 1200 characters.',
  ].join('\n');
}

function buildImplementPrompt({ workspaceDir, spec, allowedFiles, verifyCommand, maxFixRounds }) {
  const verify = verifyCommand
    ? `\`${verifyCommand}\`\nRun this exact command after your changes. The router also executes it directly after you finish; fix failures before returning.`
    : '(none provided; still run the most relevant existing tests or checks for the changed files)';
  return [
    'You are the L2 implementation worker in a hierarchical coding router. Execute the specification below precisely and autonomously.',
    '',
    `Workspace: ${workspaceDir}`,
    '',
    '## Task Specification',
    spec,
    '',
    '## Allowed Files (STRICT boundary)',
    formatListOrNone(
      allowedFiles,
      '(no explicit allowlist provided: modify only files strictly required by the spec and never touch unrelated files)',
    ),
    '- Do NOT create, edit, or delete files outside this allowlist. If a change outside the boundary is unavoidable, stop and report it instead of making the change.',
    '',
    '## Verification Command',
    verify,
    '',
    `## ${maxFixRounds}-Round Circuit Breaker (HARD LIMIT)`,
    '- After each fix attempt, re-run the verification command.',
    `- If the SAME error fails ${maxFixRounds} consecutive fix rounds, STOP immediately. Do not retry blindly or loop.`,
    '- On circuit-breaker stop, report: root cause hypothesis, what you tried, the key error excerpt, and the recommended next step.',
    `- Never exceed ${maxFixRounds} fix rounds for the same error.`,
    '',
    '## Final Report Format',
    '1. STATUS: DONE | BLOCKED | NEEDS_HUMAN',
    '2. Changes: files edited and what changed',
    '3. Verification: command run and exit status / key output',
    '4. Root cause: required when BLOCKED or when the circuit breaker tripped',
    'Keep the report concise (under 1200 characters).',
  ].join('\n');
}

function buildProgressCheckPrompt({ timeoutSec, workspaceDir }) {
  return [
    'URGENT STATUS CHECK — READ-ONLY.',
    `Your previous L2 implementation run in ${workspaceDir} reached its ${timeoutSec}s timeout.`,
    'STOP all editing immediately. Do NOT modify files and do NOT run tests or long commands.',
    '',
    'Report your current status concisely (under 1000 characters) so L0 can decide whether to continue your session or stop:',
    '1. Completed: what is already done and which files were modified',
    '2. Remaining: what work is still left',
    '3. Blockers: any bugs, test failures, or uncertainties (or "none")',
    '4. Estimated remaining time: approximate minutes needed to finish and verify',
  ].join('\n');
}

function buildContinuePrompt({ workspaceDir, spec, allowedFiles, verifyCommand, maxFixRounds }) {
  const lines = [
    'Continue your previous L2 implementation session from where you left off.',
    `Workspace: ${workspaceDir}`,
  ];
  if (spec) {
    lines.push('', '## L0 Continuation Instruction', spec);
  } else {
    lines.push(
      '',
      '## L0 Continuation Instruction',
      'Resume from your last progress, complete the remaining implementation changes, run verification, and return the concise final report.',
    );
  }
  if (allowedFiles && allowedFiles.length > 0) {
    lines.push('', '## Allowed Files (STRICT boundary)', formatListOrNone(allowedFiles, ''));
  }
  if (verifyCommand) {
    lines.push(
      '',
      '## Verification Command',
      `\`${verifyCommand}\` (respect the ${maxFixRounds}-round circuit breaker if the same error repeats).`,
    );
  }
  lines.push(
    '',
    '## Final Report Format',
    '1. STATUS: DONE | BLOCKED | NEEDS_HUMAN',
    '2. Changes: files edited and what changed',
    '3. Verification: command run and exit status / key output',
    'Keep the report concise (under 1200 characters).',
  );
  return lines.join('\n');
}

function buildReviewScoutPrompt({
  workspaceDir,
  mode,
  content,
  targetPaths,
  focusAreas,
  diffText,
  multimodalAssist = false,
  attachmentFiles = [],
}) {
  const lines = [
    'You are the L4 Review Scout — a fast, strictly READ-ONLY heterogeneous pre-review analyst.',
    `Workspace: ${workspaceDir}`,
    `Review Mode: ${mode}`,
    '',
    '## Goal',
    multimodalAssist
      ? 'Inspect the attached visual/document files (via --file) and return a compact factual multimodal description for L3 Critic.'
      : 'Independently inspect the target files, diff, and relevant callers/callees to assemble a compact factual evidence pack for L3 Critic.',
    multimodalAssist
      ? 'Do NOT issue a final verdict. Describe only what is visibly present and concrete risks; never invent unseen details.'
      : 'Do NOT issue a final verdict. Focus on concrete facts, file:line anchors, invariants, and suspicious spots.',
    '',
    '## Content / Goal Under Review',
    capTail(content, multimodalAssist ? 4000 : 8000),
    '',
    '## Target Paths',
    formatListOrNone(targetPaths, '(inspect only files directly referenced by the diff or content)'),
  ];
  if (multimodalAssist) {
    lines.push('', '## Attached Files (visual / document assets)', formatListOrNone(attachmentFiles, '(none resolved)'));
  }
  lines.push(
    '',
    '## Focus Areas',
    formatListOrNone(focusAreas, '(correctness, concurrency, edge cases, backward compatibility, security)'),
  );
  if (mode === 'diff_review' && diffText) {
    lines.push('', '## Captured Git Diff (excerpt)', capTail(diffText, multimodalAssist ? 6000 : 16000));
  }
  if (multimodalAssist) {
    lines.push(
      '',
      '## Output Format (strictly read-only, <= 1500 chars)',
      'Concise factual visual/document summary: (1) what the attachment shows (layout/sections/diagram/text), (2) concrete visible issues or risks relevant to the review, (3) facts L3 must verify.',
      'Stay <= 1500 chars. Do NOT dump raw text, do NOT guess unseen details, and do NOT edit any files.',
    );
  } else {
    lines.push(
      '',
      '## Output Format (strictly read-only, <= 2200 chars)',
      '1. Key Files & Line Ranges: relevant definitions, callers, and state mutations',
      '2. Call Chains & Invariants: assumptions that must hold across modules',
      '3. Suspicious Spots & Edge Cases: concrete potential defects or missing tests for L3 Critic to verify',
      'Do NOT dump full files and do NOT edit any files.',
    );
  }
  return lines.join('\n');
}

function buildReviewPrompt({
  workspaceDir,
  mode,
  content,
  targetPaths,
  focusAreas,
  strictness,
  diffText,
  scoutEvidence = '',
  attachmentFiles = [],
  multimodalNote = '',
}) {
  const modeDesc =
    mode === 'spec_review'
      ? 'Audit this implementation Spec / architecture plan for logical flaws, hidden assumptions, missing edge cases, race conditions, and over-engineering.'
      : mode === 'diff_review'
        ? 'Audit the real git diff against the change goal/spec for regression risks, breaking interfaces, out-of-scope edits, concurrency/data-integrity bugs, and missing test coverage.'
        : 'Audit this document/proposal/analysis for logical gaps, inconsistent definitions, unsupported claims, and missing evidence.';
  const strictBlock =
    strictness === 'adversarial'
      ? [
          '- ADVERSARIAL RED-TEAM MODE: Do NOT be polite, do NOT repeat background, and do NOT rubber-stamp a plan just because it looks complete.',
          '- Actively hunt for fatal defects, subtle edge cases, race conditions, data corruption, backward-compatibility breaks, and simpler/safer alternatives.',
        ]
      : [
          '- Constructive rigorous review: focus on correctness, edge cases, and maintainability.',
        ];
  const lines = [
    'You are the L3 Critic — an independent, strictly READ-ONLY heterogeneous reviewer.',
    `Workspace: ${workspaceDir}`,
    `Review Mode: ${mode}`,
    `Objective: ${modeDesc}`,
    '',
    '## Content / Goal Under Review',
    capTail(content, 24000),
    '',
    '## Target Paths (read-only verification scope)',
    formatListOrNone(targetPaths, '(none specified; inspect only directly relevant files)'),
    '',
    '## Focus Areas',
    formatListOrNone(focusAreas, '(general: correctness, concurrency, edge cases, backward compatibility, security)'),
  ];
  if (scoutEvidence) {
    lines.push(
      '',
      '## L4 Independent Evidence Pack (pre-scanned by heterogeneous scout)',
      capTail(scoutEvidence, 3000),
      '(Verify any critical finding directly against the diff/files before blocking.)',
    );
  }
  if (Array.isArray(attachmentFiles) && attachmentFiles.length > 0) {
    lines.push('', '## Attached Files (visual / document assets)', formatListOrNone(attachmentFiles, ''));
  }
  if (multimodalNote) {
    lines.push('', '## Multimodal Coverage Note', multimodalNote);
  }
  if (mode === 'diff_review') {
    lines.push('', '## Captured Git Diff', diffText ? capTail(diffText, 24000) : '(no git diff captured; inspect target_paths directly)');
  }
  lines.push(
    '',
    '## Hard Rules',
    '- STRICTLY READ-ONLY: never edit, create, or delete files, and never run mutating commands.',
    ...strictBlock,
    '- Return ONLY a single valid JSON object (no markdown commentary outside the JSON block) matching this exact schema:',
    '```json',
    '{',
    '  "verdict": "APPROVE | CHANGES_REQUESTED | BLOCK",',
    '  "blocking_issues": [',
    '    {',
    '      "severity": "critical | major",',
    '      "location": "path/to/file.ext:10-25 or Spec section",',
    '      "issue": "concrete defect description",',
    '      "why_it_breaks": "trigger condition and impact",',
    '      "suggested_fix": "minimal fix"',
    '    }',
    '  ],',
    '  "blind_spots": ["hidden assumption or edge case missed by L0/L2"],',
    '  "alternative_approach": "simpler or safer alternative if one clearly exists, otherwise null",',
    '  "summary": "overall verdict in <= 200 characters"',
    '}',
    '```',
  );
  return lines.join('\n');
}

const VALID_VERDICTS = new Set(['APPROVE', 'CHANGES_REQUESTED', 'BLOCK']);

/**
 * Extracts and validates the structured JSON response from L3 Critic.
 * Falls back gracefully when the model returns non-JSON prose.
 */
export function parseReviewJson(rawText, fallbackSummary = '') {
  const text = String(rawText ?? '').trim();
  const candidates = [];

  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(text)) !== null) {
    if (m[1] && m[1].trim()) candidates.push(m[1].trim());
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    candidates.unshift(text);
  }

  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      const rawVerdict = String(obj.verdict || '').trim().toUpperCase();
      const verdict = VALID_VERDICTS.has(rawVerdict) ? rawVerdict : 'CHANGES_REQUESTED';
      const blockingIssues = Array.isArray(obj.blocking_issues)
        ? obj.blocking_issues
            .filter((item) => item && typeof item === 'object')
            .map((item) => ({
              severity: String(item.severity || 'major').toLowerCase() === 'critical' ? 'critical' : 'major',
              location: String(item.location || 'unspecified'),
              issue: String(item.issue || ''),
              why_it_breaks: String(item.why_it_breaks || ''),
              suggested_fix: String(item.suggested_fix || ''),
            }))
        : [];
      const blindSpots = Array.isArray(obj.blind_spots)
        ? obj.blind_spots.map((s) => String(s)).filter(Boolean)
        : [];
      const alt =
        obj.alternative_approach === null || obj.alternative_approach === undefined || obj.alternative_approach === ''
          ? null
          : String(obj.alternative_approach);
      const summary = typeof obj.summary === 'string' && obj.summary.trim()
        ? obj.summary.trim()
        : fallbackSummary || `Critic verdict: ${verdict}`;
      return {
        parsed: true,
        verdict,
        blocking_issues: blockingIssues,
        blind_spots: blindSpots,
        alternative_approach: alt,
        summary,
      };
    } catch {
      // try next candidate
    }
  }

  return {
    parsed: false,
    verdict: 'CHANGES_REQUESTED',
    blocking_issues: [],
    blind_spots: [],
    alternative_approach: null,
    summary: text || fallbackSummary || 'L3 Critic returned unstructured output.',
  };
}

function pathsOverlap(absA, absB) {
  if (absA === absB) return true;
  const relAB = path.relative(absA, absB);
  if (relAB && !relAB.startsWith('..') && !path.isAbsolute(relAB)) return true;
  const relBA = path.relative(absB, absA);
  if (relBA && !relBA.startsWith('..') && !path.isAbsolute(relBA)) return true;
  return false;
}

/**
 * Validates that every task in a non-worktree write swarm declares a non-empty
 * `allowed_files` list and that all tasks' allowed_files are pairwise disjoint.
 */
export function validateDisjointAllowedFiles(tasks, workspaceDir) {
  const normalizedPerTask = [];
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const id = String(t?.id || `shard-${i + 1}`);
    const list = normalizeStringList(t?.allowed_files);
    if (list.length === 0) {
      return {
        ok: false,
        error: `Swarm write task "${id}" must declare non-empty allowed_files when isolate_worktree is false`,
      };
    }
    const resolved = list.map((f) => ({
      raw: f,
      abs: path.resolve(workspaceDir, expandHome(f)),
    }));
    normalizedPerTask.push({ id, files: resolved });
  }

  for (let i = 0; i < normalizedPerTask.length; i++) {
    for (let j = i + 1; j < normalizedPerTask.length; j++) {
      const a = normalizedPerTask[i];
      const b = normalizedPerTask[j];
      for (const fa of a.files) {
        for (const fb of b.files) {
          if (pathsOverlap(fa.abs, fb.abs)) {
            return {
              ok: false,
              error: `Overlapping allowed_files between swarm tasks "${a.id}" (${fa.raw}) and "${b.id}" (${fb.raw}). Use disjoint allowed_files or set isolate_worktree: true.`,
            };
          }
        }
      }
    }
  }
  return { ok: true };
}

function buildSwarmShardPrompt({ workspaceDir, mode, sharedSop, shard, blackboardSection = '' }) {
  const allowedFiles = normalizeStringList(shard.allowed_files);
  const lines = [
    `You are a Swarm ${mode === 'write' ? 'write' : 'read-only'} worker executing shard "${shard.id}".`,
    `Workspace: ${workspaceDir}`,
    '',
    '## Shared SOP (apply strictly)',
    sharedSop,
  ];
  const bbSection = typeof blackboardSection === 'string' ? blackboardSection.trim() : '';
  if (bbSection) {
    lines.push('', bbSection);
  }
  lines.push('', '## Shard Target', shard.target);
  if (shard.extra_spec) {
    lines.push('', '## Shard-Specific Instructions', String(shard.extra_spec));
  }
  if (mode === 'readonly') {
    lines.push(
      '',
      '## Rules',
      '- READ-ONLY: do not create, edit, or delete any file.',
      '- Focus strictly on this shard target and follow the Shared SOP output format.',
      '- Keep the response concise (under 1000 characters).',
    );
  } else {
    lines.push(
      '',
      '## Allowed Files (STRICT boundary)',
      formatListOrNone(
        allowedFiles,
        '(isolated worktree: modify only files strictly required by this shard)',
      ),
      '- Do NOT modify files outside your shard scope.',
    );
    if (shard.verify_command) {
      lines.push('', '## Verification Command', `Run \`${shard.verify_command}\` after your changes and ensure it passes.`);
    }
    lines.push('', '## Final Report', 'Concise summary (under 800 characters): STATUS, changed files, verification outcome.');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Git / verify helpers
// ---------------------------------------------------------------------------

function parseGitStatusShort(stdout) {
  const files = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let p = line.slice(3).trim();
    if (p.includes(' -> ')) p = p.split(' -> ').pop().trim();
    if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
      p = p.slice(1, -1);
    }
    if (p && !files.includes(p)) files.push(p);
    if (files.length >= 100) break;
  }
  return files;
}

function extractVerifyErrors(stdout, stderr, maxChars = 800) {
  const limit = clampPositiveInt(maxChars, 800);
  const combined = stripAnsi(`${stderr || ''}\n${stdout || ''}`);
  const lines = combined
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return '';
  const errorRe = /(?:^|\b)(?:error|err!|failed|fail|failure|failing|exception|traceback|assert(?:ion)?|cannot|can't|not found|fatal|panic)\b|[A-Za-z]*(?:Error|Exception)\b|✗|✘|×/i;
  const picked = lines.filter((l) => errorRe.test(l));
  const pool = picked.length > 0 ? picked : lines;
  let out = pool.slice(-12).join('\n').trim();
  if (out.length > limit) out = out.slice(out.length - limit).trim();
  return out;
}

// ---------------------------------------------------------------------------
// route_verify helpers
// ---------------------------------------------------------------------------

const SHELL_COMMAND_START_RE =
  /^\s*(?:cd|pwd|npm|pnpm|yarn|bun|npx|node|deno|python3?|pip3?|uv|pytest|go|cargo|rustc|make|cmake|mvn|mvnw|gradle|gradlew|dotnet|ruby|bundle|rake|php|composer|tsc|jest|vitest|eslint|biome|prettier|bash|sh|zsh|fish|git|rg|grep|find|ls|cat|head|tail|sed|awk|curl|wget|docker|docker-compose|kubectl|terraform|test|\[|mkdir|cp|mv|rm|touch|echo|printf|true|false|sleep|timeout|env|which|command|diff|cmp|xargs|jq|opencode|rsync|tar|zip|unzip)\b/;

/** Heuristic: does the input look like a shell command rather than a descriptive goal? */
export function looksLikeShellCommand(input) {
  const s = String(input ?? '').trim();
  if (!s) return false;
  if (SHELL_COMMAND_START_RE.test(s)) return true;
  // Executable path form: ./script, ../bin/tool, /usr/bin/env, ~/bin/x
  if (/^(?:\.{1,2}\/|~\/|\/)[^\s]+/.test(s)) return true;
  // Anything containing shell operators but no CJK prose is treated as a command.
  if (/(?:&&|\|\||[;|]|(?:\s|^)\S*\s*>|\$\()/.test(s) && !/[\u3400-\u9fff]/.test(s)) {
    if (/^[\w./~-]+(?:\s|$)/.test(s)) return true;
  }
  return false;
}

function buildVerifyEvidence({ commandLike, commandOrGoal, exitCode, direct }) {
  if (commandLike) {
    return [
      '## Direct shell run (FAILED)',
      `Command: \`${commandOrGoal}\``,
      `Exit code: ${exitCode}${direct?.timedOut ? ' (timed out)' : ''}`,
      '### Output (tail; full raw output is kept in the router log)',
      capTail((direct?.stderr || '') + (direct?.stderr && direct?.stdout ? '\n' : '') + (direct?.stdout || ''), 12000) || '(no output)',
    ].join('\n');
  }
  return [
    '## Verification goal (descriptive, not a shell command)',
    commandOrGoal,
    '### Context',
    'Assess this goal against the workspace in read-only mode and identify what evidence, root cause, or checks are needed.',
  ].join('\n');
}

function buildExploreAnalysisPrompt({ workspaceDir, evidenceBlock }) {
  return [
    'You are the L1 verification analyst in a hierarchical coding router.',
    `Workspace: ${workspaceDir}`,
    '',
    evidenceBlock,
    '',
    '## Task',
    'Read-only analysis. Compress the failure logs or assess the goal, locate the root cause with key file paths and line ranges, and state the minimal fix (or the exact checks needed to verify the goal).',
    '',
    '## Output rules',
    '- If the root cause is clear from the logs and a small read-only inspection, return a concise diagnosis: key files + line ranges, root cause, minimal fix suggestion, and the exact verification command to rerun.',
    '- If deeper multi-file diagnosis or code changes are needed, start your reply with the exact token NEEDS_DEEP_DIAGNOSIS on the first line, then briefly state what you found.',
    '- Do NOT dump full files. Keep the answer under 1200 characters when possible.',
  ].join('\n');
}

function buildCoderEscalationPrompt({ workspaceDir, evidenceBlock, commandLike, commandOrGoal, l1Text, maxFixRounds }) {
  return [
    'You are the L2 escalation worker in a hierarchical coding router. L1 verification analysis could not settle the issue or requested deep diagnosis.',
    `Workspace: ${workspaceDir}`,
    '',
    evidenceBlock,
    '',
    '## L1 analysis',
    l1Text || '(no usable L1 output)',
    '',
    '## Task',
    commandLike
      ? `Diagnose the root cause, apply the minimal fix, and rerun \`${commandOrGoal}\` until it passes.`
      : 'Diagnose the root cause for the verification goal and report findings. Apply a minimal fix only if it is clearly required and safe.',
    '',
    '## Circuit breaker',
    `If the same error fails ${maxFixRounds} consecutive fix rounds, stop immediately and report the root cause instead of retrying or looping.`,
    '',
    '## Output',
    'Report concisely (under 1200 characters): STATUS (DONE | BLOCKED | NEEDS_HUMAN), root cause, files changed, verification result.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Router factory
// ---------------------------------------------------------------------------

/**
 * Creates a router instance. All I/O dependencies can be injected for tests:
 *   spawn(impl), probeUrl(impl), execCommand(impl), now(fn), configPath(string)
 */
export function createRouter(deps = {}) {
  const spawnImpl = deps.spawn || spawn;
  const probeUrlImpl = deps.probeUrl || probeUrl;
  const runProcessImpl = typeof deps.runProcess === 'function' ? deps.runProcess : null;
  const runShellImpl = typeof deps.runShell === 'function' ? deps.runShell : null;
  const detectServerImpl = typeof deps.detectServer === 'function' ? deps.detectServer : null;
  const getVersionImpl = typeof deps.getVersion === 'function' ? deps.getVersion : null;
  const execCommandImpl =
    runShellImpl && typeof deps.execCommand !== 'function'
      ? async (command, opts = {}) => {
          try {
            return normalizeExecResult(await runShellImpl(command, opts));
          } catch (err) {
            return {
              exitCode: 127,
              stdout: '',
              stderr: err?.message ? String(err.message) : String(err),
              timedOut: false,
              durationMs: 0,
            };
          }
        }
      : deps.execCommand || execShellCommand;
  const nowFn = deps.now || (() => Date.now());
  const configPath = deps.configPath || process.env.OPENCODE_ROUTER_CONFIG || DEFAULT_CONFIG_PATH;
  const defaultConversationId = deps.defaultConversationId;
  const hasInjectedServerDeps = Boolean(deps.execCommand || deps.runShell || deps.spawn || deps.detectServer);
  const serverDeps = {
    ...(deps.probeUrl ? { probeUrl: deps.probeUrl } : {}),
    execCommand: execCommandImpl,
    ...(deps.spawnWarmServer ? { spawnWarmServer: deps.spawnWarmServer } : {}),
    ...(!hasInjectedServerDeps ? { spawnWarmServer: spawnImpl } : {}),
  };
  const stateStore = deps.stateStore || createStateStore({ persist: deps.persistState !== false });

  let initialCfg = null;
  try {
    initialCfg = loadConfig(configPath);
  } catch {
    initialCfg = {
      log_dir: DEFAULT_LOG_DIR,
      blackboard: { ...DEFAULT_BLACKBOARD },
    };
  }
  const initialLogDir = initialCfg?.log_dir || DEFAULT_LOG_DIR;
  const blackboardStore = createBlackboardStore({
    logDir: initialLogDir,
    config: initialCfg?.blackboard || DEFAULT_BLACKBOARD,
    onScopeChange: (scope) => {
      try {
        const parentTaskId =
          typeof scope?.parent_task_id === 'string' && scope.parent_task_id.trim()
            ? scope.parent_task_id.trim()
            : null;
        if (!parentTaskId) return;
        if (!stateStore.getTask(parentTaskId)) return;
        stateStore.updateTask(parentTaskId, {
          blackboard_id: scope.scope_id,
          blackboard_summary: summarizeBlackboard(scope),
        });
      } catch {
        /* non-fatal */
      }
    },
  });

  function taskLinkage(input = {}, callOptions = {}) {
    const linkage = {};
    const rawParent =
      (typeof input?.parent_task_id === 'string' && input.parent_task_id.trim()) ||
      (typeof callOptions?.parentTaskId === 'string' && callOptions.parentTaskId.trim()) ||
      null;
    if (rawParent) linkage.parent_task_id = rawParent;
    for (const key of ['workflow_id', 'stage_id', 'blackboard_id']) {
      const raw = input?.[key];
      if (typeof raw === 'string' && raw.trim()) linkage[key] = raw.trim();
    }
    return linkage;
  }

  const taskSemaphore = createSemaphore(DEFAULT_CONCURRENCY.max_parallel_tasks);
  const writeSemaphore = createSemaphore(DEFAULT_CONCURRENCY.max_parallel_writes);
  const backgroundTasks = new Map();

  let lastCall = null;
  let inFlightSubagents = 0;
  let warmServerStartPromise = null;

  function beginDispatch(plannedConcurrency = 1) {
    inFlightSubagents += 1;
    const active = inFlightSubagents;
    const planned = Math.max(1, Math.floor(Number(plannedConcurrency) || 1));
    const isMulti = Math.max(active, planned) >= 2;
    let released = false;
    return {
      mode: isMulti ? 'multi' : 'single',
      active,
      planned,
      isMulti,
      release() {
        if (released) return;
        released = true;
        if (inFlightSubagents > 0) inFlightSubagents -= 1;
      },
    };
  }

  function getConfig(_workspace = process.cwd()) {
    const cfg = loadConfig(configPath);
    stateStore.setLogDir(cfg.log_dir);
    blackboardStore.setLogDir(cfg.log_dir);
    taskSemaphore.setLimit(cfg.concurrency?.max_parallel_tasks || DEFAULT_CONCURRENCY.max_parallel_tasks);
    writeSemaphore.setLimit(cfg.concurrency?.max_parallel_writes || DEFAULT_CONCURRENCY.max_parallel_writes);
    return cfg;
  }

  async function detectServerNow(cfg) {
    if (detectServerImpl) {
      try {
        const raw = await detectServerImpl(cfg);
        if (raw && typeof raw === 'object') {
          const mode = raw.mode || (raw.online ? 'custom-server' : 'standalone');
          const online =
            raw.online === undefined
              ? mode === 'custom-server' || mode === 'background-service'
              : Boolean(raw.online);
          const info = { online, url: raw.url ?? null, mode };
          if (mode === 'warm-server' && typeof raw.password === 'string' && raw.password) {
            info.password = raw.password;
          }
          return info;
        }
      } catch {
        // fall through to standalone
      }
      return { online: false, url: null, mode: 'standalone' };
    }
    if (warmServerStartPromise) return warmServerStartPromise;
    const p = (async () => {
      try {
        return await detectHotServer(cfg, serverDeps);
      } finally {
        if (warmServerStartPromise === p) warmServerStartPromise = null;
      }
    })();
    warmServerStartPromise = p;
    return p;
  }

  function resolveIdleTimeoutSec(input, callOptions, cfg) {
    const candidates = [
      input?.idle_timeout_sec,
      input?.options?.idle_timeout_sec,
      callOptions?.idle_timeout_sec,
    ];
    for (const raw of candidates) {
      if (raw === undefined || raw === null || raw === '') continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    const cfgN = Number(cfg?.idle_timeout_sec);
    return Number.isFinite(cfgN) && cfgN > 0 ? cfgN : 0;
  }

  function timestamp() {
    return new Date(nowFn()).toISOString();
  }

  function computeDeadlineAt(input, callOptions, cfg) {
    const explicit = Number(input?.deadline_sec);
    if (input?.deadline_sec !== undefined && input?.deadline_sec !== null && input?.deadline_sec !== '' && Number.isFinite(explicit) && explicit > 0) {
      return nowFn() + explicit * 1000;
    }
    const enforce = callOptions?.enforceSyncDeadline;
    if (enforce === false) return null;
    const syncSec = Number(cfg?.sync_deadline_sec);
    const hasSync = Number.isFinite(syncSec) && syncSec > 0;
    if (enforce === true) return hasSync ? nowFn() + syncSec * 1000 : null;
    if (!input?.timeout_sec && hasSync) return nowFn() + syncSec * 1000;
    return null;
  }

  function shouldAutoBackground(input, callOptions, cfg) {
    const syncSec = Number(cfg?.sync_deadline_sec);
    return (
      cfg?.auto_background_on_sync_deadline !== false &&
      input?.auto_background !== false &&
      input?.async !== true &&
      callOptions?.asyncTask !== true &&
      callOptions?.enforceSyncDeadline !== false &&
      Number.isFinite(syncSec) &&
      syncSec > 0
    );
  }

  async function maybeAutoBackground({ tool, input, callOptions, cfg, startInfo, run }) {
    if (!shouldAutoBackground(input, callOptions, cfg)) return null;
    const signal = callOptions?.signal || input?.signal || null;
    if (signal?.aborted) {
      throw new AbortError('Aborted');
    }
    const started = startBackgroundTask({ tool, input, callOptions, startInfo, run });
    const handle = backgroundTasks.get(started?.task_id);
    if (!handle || !handle.promise) return started;
    const syncMs = Math.max(1, Math.round(Number(cfg.sync_deadline_sec) * 1000));
    const sentinel = Symbol('auto-background-timeout');
    let timer = null;
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve(sentinel), syncMs);
    });
    let outcome;
    let abortHandler = null;
    const abortPromise = signal
      ? new Promise((_, reject) => {
          abortHandler = () => {
            try {
              handle.controller?.abort();
            } catch {
              /* ignore */
            }
            reject(new AbortError('Aborted'));
          };
          signal.addEventListener('abort', abortHandler, { once: true });
        })
      : null;
    try {
      outcome = await Promise.race(
        abortPromise ? [handle.promise, timeoutPromise, abortPromise] : [handle.promise, timeoutPromise],
      );
    } catch (err) {
      if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        try {
          handle.controller?.abort();
        } catch {
          /* ignore */
        }
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && abortHandler) {
        try {
          signal.removeEventListener('abort', abortHandler);
        } catch {
          /* ignore */
        }
      }
    }
    if (outcome !== sentinel) return outcome;
    const progress = handle.progress ?? null;
    return {
      status: 'running',
      auto_backgrounded: true,
      task_id: started.task_id,
      tool,
      session_id: progress?.session_id ?? handle.result?.session_id ?? null,
      progress,
      message:
        'Sync wait budget reached; task automatically promoted to background. Use wait/task/cancel with task_id.',
    };
  }

  function pruneCompletedBackgroundTasks(maxCompleted = 50) {
    const completed = [...backgroundTasks.entries()].filter(
      ([, handle]) => handle && handle.status !== 'running',
    );
    if (completed.length <= maxCompleted) return;
    completed.sort((a, b) => {
      const ta = Date.parse(a[1].finished_at || a[1].updated_at || a[1].started_at || '') || 0;
      const tb = Date.parse(b[1].finished_at || b[1].updated_at || b[1].started_at || '') || 0;
      return ta - tb;
    });
    for (const [id] of completed.slice(0, completed.length - maxCompleted)) {
      backgroundTasks.delete(id);
    }
  }

  function startBackgroundTask({ tool, input, callOptions, startInfo, run }) {
    const taskId = callOptions?.taskId || generateTaskId(tool);
    const controller = new AbortController();
    const startedAtMs = nowFn();
    const startedAtIso = new Date(startedAtMs).toISOString();
    const handle = {
      taskId,
      tool,
      startedAt: startedAtMs,
      started_at: startedAtIso,
      updated_at: startedAtIso,
      status: 'running',
      progress: { status: 'starting', started_at: startedAtIso },
      controller,
      signal: controller.signal,
      result: null,
      error: null,
      promise: null,
      input,
      async: true,
    };
    backgroundTasks.set(taskId, handle);
    pruneCompletedBackgroundTasks(50);

    let lastProgressPersistAt = null;
    try {
      const info = typeof startInfo === 'function' ? startInfo(taskId, startedAtIso) : { ...(startInfo || {}) };
      stateStore.startTask({
        ...info,
        id: taskId,
        started_at: startedAtIso,
        async: true,
        progress: handle.progress,
      });
    } catch {
      /* non-fatal */
    }

    const onProgress = (progress) => {
      handle.progress = progress && typeof progress === 'object' ? { ...progress } : progress;
      handle.updated_at = new Date(nowFn()).toISOString();
      const nowMs = nowFn();
      if (lastProgressPersistAt === null || nowMs - lastProgressPersistAt >= 1000) {
        lastProgressPersistAt = nowMs;
        try {
          if (handle.progress && typeof handle.progress === 'object') {
            stateStore.updateTaskProgress(taskId, handle.progress);
          }
        } catch {
          /* non-fatal */
        }
      }
      if (typeof callOptions?.onProgress === 'function') {
        try {
          callOptions.onProgress(handle.progress);
        } catch {
          /* non-fatal */
        }
      }
    };

    const innerCallOptions = {
      ...callOptions,
      signal: controller.signal,
      enforceSyncDeadline: false,
      taskId,
      onProgress,
      asyncTask: true,
    };

    handle.promise = (async () => {
      try {
        const res = await run({ ...input, async: false }, innerCallOptions);
        handle.result = res;
        handle.status = res?.status || 'ok';
        handle.finished_at = new Date(nowFn()).toISOString();
        if (res && res.progress_check && res.progress_check.progress) {
          handle.progress = res.progress_check.progress;
        } else if (res && res.progress && typeof res.progress === 'object') {
          handle.progress = res.progress;
        }
        const existing = stateStore.getTask(taskId, { reload: false });
        const resultStatus = res?.status || 'failed';
        const isFailure =
          res?.status &&
          !['ok', 'passed', 'diagnosed', 'partial', 'paused_for_orchestrator'].includes(res.status);
        const summary = res?.summary ?? existing?.summary ?? null;
        const errorField = res?.error ?? (isFailure ? summary || resultStatus : null);
        const finishInfo = {
          status: resultStatus,
          summary,
          session_id:
            res?.session_id ??
            res?.progress_check?.session_id ??
            existing?.session_id ??
            null,
          modified_files: Array.isArray(res?.modified_files)
            ? res.modified_files
            : existing?.modified_files || [],
          progress: handle.progress ?? null,
          error: errorField,
          tool,
          async: true,
          duration_ms: Number.isFinite(Number(res?.duration_ms))
            ? Number(res.duration_ms)
            : Math.max(0, nowFn() - startedAtMs),
        };
        if (res && res.verdict !== undefined) finishInfo.verdict = res.verdict;
        if (res && res.review !== undefined) finishInfo.review = res.review;
        if (res && res.timed_out !== undefined) finishInfo.timed_out = Boolean(res.timed_out);
        if (res && res.log_path !== undefined) finishInfo.log_path = res.log_path;
        if (res && res.fallback_level !== undefined) finishInfo.fallback_level = res.fallback_level;
        if (res && res.fallback_reasons !== undefined) finishInfo.fallback_reasons = res.fallback_reasons;
        if (res && res.model_used !== undefined) finishInfo.model_used = res.model_used;
        if (res && res.workflow_id !== undefined) finishInfo.workflow_id = res.workflow_id;
        if (res && res.stage_id !== undefined) finishInfo.stage_id = res.stage_id;
        if (res && res.workflow_state !== undefined) finishInfo.workflow_state = res.workflow_state;
        if (res && res.blackboard_id !== undefined) finishInfo.blackboard_id = res.blackboard_id;
        if (res && res.blackboard_summary !== undefined) {
          finishInfo.blackboard_summary = res.blackboard_summary;
        }
        try {
          stateStore.finishTask(taskId, finishInfo);
        } catch {
          /* non-fatal */
        }
        pruneCompletedBackgroundTasks(50);
        return res;
      } catch (err) {
        const errorMsg = err?.message || String(err);
        handle.error = errorMsg;
        handle.status = 'failed';
        handle.finished_at = new Date(nowFn()).toISOString();
        const res = { status: 'failed', error: errorMsg, summary: errorMsg };
        handle.result = res;
        try {
          stateStore.finishTask(taskId, {
            status: 'failed',
            summary: errorMsg,
            session_id: null,
            modified_files: [],
            progress: handle.progress || null,
            error: errorMsg,
            tool,
            async: true,
            duration_ms: Math.max(0, nowFn() - startedAtMs),
          });
        } catch {
          /* non-fatal */
        }
        pruneCompletedBackgroundTasks(50);
        return res;
      }
    })();

    return {
      status: 'running',
      async: true,
      task_id: taskId,
      tool,
      session_id: null,
      started_at: startedAtIso,
    };
  }

  function resolveProfileConfig(cfg, profileName, fallbackCfg) {
    const rawKey = typeof profileName === 'string' ? profileName.trim() : '';
    const key = rawKey === 'worker_light' ? 'coder' : rawKey;
    if (!key) return { name: fallbackCfg.name || 'default', tier: fallbackCfg };
    if (key === 'coder_fast') {
      return {
        name: 'coder_fast',
        tier: { ...(cfg.coder_fast || DEFAULT_CODER_FAST), name: 'coder_fast' },
      };
    }
    const profiles = cfg.swarm?.profiles || {};
    if (profiles[key] && typeof profiles[key] === 'object') {
      return { name: key, tier: { ...profiles[key], name: key } };
    }
    if (key === 'explore') return { name: 'explore', tier: { ...cfg.explore, name: 'explore' } };
    if (key === 'coder') return { name: 'coder', tier: { ...cfg.coder, name: 'coder' } };
    return { name: fallbackCfg.name || 'default', tier: fallbackCfg };
  }

  function tierList(cfg, kind, profileOverride = null, timeoutSecOverride = null, plannedConcurrency = 1) {
    const isMultiConcurrency =
      Math.max(inFlightSubagents, Math.max(1, Math.floor(Number(plannedConcurrency) || 1))) >= 2;
    const chainForRole = (roleObj) => {
      const single = Array.isArray(roleObj?.single_chain) && roleObj.single_chain.length > 0
        ? roleObj.single_chain
        : null;
      const multi = Array.isArray(roleObj?.multi_chain) && roleObj.multi_chain.length > 0
        ? roleObj.multi_chain
        : null;
      if (!single && !multi) return null;
      const selected = isMultiConcurrency ? (multi || single) : (single || multi);
      return selected.map((entry, idx) => ({
        ...entry,
        name: entry.name || `${kind}_${isMultiConcurrency ? 'multi' : 'single'}_${idx + 1}`,
      }));
    };

    if (kind === 'review_scout') {
      const roleChain = chainForRole(cfg.review_scout);
      if (roleChain) {
        const fallbacks = Array.isArray(cfg.review_scout?.fallback)
          ? cfg.review_scout.fallback.map((entry, idx) => ({
              ...entry,
              name: entry.name || `review_scout_fallback_${idx + 1}`,
            }))
          : [];
        const seen = new Set(roleChain.map((entry) => formatModelSpec(entry.model, entry.variant)));
        return [...roleChain, ...fallbacks.filter((entry) => !seen.has(formatModelSpec(entry.model, entry.variant)))];
      }
      const scoutFallbacks = Array.isArray(cfg.review_scout?.fallback)
        ? cfg.review_scout.fallback.map((entry, idx) => ({
            ...entry,
            name: entry.name || `review_scout_fallback_${idx + 1}`,
          }))
        : [];
      return [{ ...cfg.review_scout, name: 'review_scout' }, ...scoutFallbacks];
    }

    if (kind === 'critic' || kind === 'review') {
      const criticFallbacks = Array.isArray(cfg.critic?.fallback)
        ? cfg.critic.fallback.map((entry, idx) => ({
            ...entry,
            name: entry.name || `critic_fallback_${idx + 1}`,
          }))
        : [];
      return [{ ...cfg.critic, name: 'critic' }, ...criticFallbacks];
    }

    const overrideNum = Number(timeoutSecOverride);
    const hasTimeoutOverride = Number.isFinite(overrideNum) && overrideNum > 0;
    const applyTimeoutOverride = (entry) => (hasTimeoutOverride ? { ...entry, timeout_sec: overrideNum } : entry);
    const applyRoleTimeout = (primary) => {
      const resolvedPrimary = applyTimeoutOverride(primary);
      const roleTimeout = Number(resolvedPrimary.timeout_sec) > 0 ? Number(resolvedPrimary.timeout_sec) : null;
      const primaryModelSpec = formatModelSpec(resolvedPrimary.model, resolvedPrimary.variant);
      const fallbacks = cfg.fallback_chain
        .map((entry, idx) => ({
          ...entry,
          name: entry.name || `fallback_${idx + 1}`,
          ...(roleTimeout !== null ? { timeout_sec: roleTimeout } : {}),
        }))
        .filter((entry) => formatModelSpec(entry.model, entry.variant) !== primaryModelSpec);
      return [resolvedPrimary, ...fallbacks];
    };

    if (kind === 'explore') {
      const roleChain = !profileOverride ? chainForRole(cfg.explore) : null;
      if (roleChain) return roleChain.map(applyTimeoutOverride);
      const primary = profileOverride
        ? resolveProfileConfig(cfg, profileOverride, { ...cfg.explore, name: 'explore' }).tier
        : { ...cfg.explore, name: 'explore' };
      return applyRoleTimeout(primary);
    }
    if (kind === 'swarm') {
      const defName = cfg.swarm?.default_profile || 'coder';
      const requestedName = profileOverride || defName;
      if (requestedName === 'coder_fast') {
        const fastChain = chainForRole(cfg.coder_fast || DEFAULT_CODER_FAST);
        if (fastChain) return fastChain.map(applyTimeoutOverride);
      }
      const fallbackTier =
        cfg.swarm?.profiles?.[defName] || DEFAULT_SWARM.profiles.coder;
      const primary = resolveProfileConfig(cfg, requestedName, {
        ...fallbackTier,
        name: defName,
      }).tier;
      return applyRoleTimeout(primary);
    }
    if (profileOverride === 'coder_fast') {
      const fastChain = chainForRole(cfg.coder_fast || DEFAULT_CODER_FAST);
      if (fastChain) return fastChain.map(applyTimeoutOverride);
    }
    const roleChain = !profileOverride ? chainForRole(cfg.coder) : null;
    if (roleChain) return roleChain.map(applyTimeoutOverride);
    const primary = profileOverride
      ? resolveProfileConfig(cfg, profileOverride, { ...cfg.coder, name: 'coder' }).tier
      : { ...cfg.coder, name: 'coder' };
    return applyRoleTimeout(primary);
  }

  function buildRunArgs(mode, modelSpec, server, prompt, sessionId = null, files = []) {
    const args = ['run'];
    if (typeof sessionId === 'string' && sessionId.trim()) {
      args.push('--session', sessionId.trim());
    }
    args.push('--model', modelSpec);
    if (
      mode === 'explore' ||
      mode === 'review' ||
      mode === 'critic' ||
      mode === 'review_scout' ||
      mode === 'swarm_readonly'
    ) {
      args.push('--agent', 'plan');
    } else if (mode === 'implement' || mode === 'swarm_write') {
      args.push('--auto');
    }
    args.push('--archived', '--format', 'json');
    if (server && (server.mode === 'custom-server' || server.mode === 'warm-server') && server.url) {
      args.push('--server', server.url);
    } else if (!server || server.mode === 'standalone') {
      args.push('--standalone');
    }
    // background-service: `opencode run` auto-connects to the running service
    const existingFiles = Array.isArray(files)
      ? files.filter((file) => {
          if (typeof file !== 'string' || !file.trim()) return false;
          try {
            return fs.statSync(file).isFile();
          } catch {
            return false;
          }
        })
      : [];
    for (const file of existingFiles) {
      args.push('--file', file);
    }
    args.push(prompt);
    return args;
  }

  async function runSingleOpenCodeCall({
    args,
    workspaceDir,
    timeoutSec,
    env = {},
    signal = null,
    idleTimeoutSec = 0,
    onProgress = null,
    deadlineAt = null,
    taskId = null,
  }) {
    const recordChildSpawn = (pid) => {
      if (!taskId) return;
      const n = Number(pid);
      if (!Number.isFinite(n) || n <= 0) return;
      try {
        stateStore.updateTaskProcess(taskId, {
          owner_pid: process.pid,
          child_pid: n,
          child_pgid: n,
          child_start_time: readProcStartTime(n),
        });
      } catch {
        /* non-fatal */
      }
    };
    const clearChildPids = () => {
      if (!taskId) return;
      try {
        stateStore.updateTaskProcess(taskId, { child_pid: null, child_pgid: null, child_start_time: null });
      } catch {
        /* non-fatal */
      }
    };
    const deadlineResult = () => ({
      exitCode: 124,
      stdout: '',
      stderr: 'Sync deadline exceeded',
      timedOut: true,
      idleTimedOut: false,
      aborted: false,
      deadlineExceeded: true,
      durationMs: 0,
      progress: createNdjsonProgressTracker().snapshot(),
    });
    const workerEnv = {
      ...(env && typeof env === 'object' ? env : {}),
      OPENCODE_ROUTER_SUBAGENT: '1',
      OPENCODE_ROUTER_WORKER_ROLE: 'worker',
    };
    if (deadlineAt !== null && deadlineAt - nowFn() <= 1000) {
      return deadlineResult();
    }
    const semaphoreOpts = {
      signal,
      taskId: null,
      label: 'opencode-call',
      ...(deadlineAt !== null ? { timeoutMs: Math.max(1, deadlineAt - nowFn()) } : {}),
    };
    try {
      return await taskSemaphore.run(async () => {
        let effectiveTimeoutSec = timeoutSec;
        if (deadlineAt !== null) {
          const remainingSec = Math.floor((deadlineAt - nowFn()) / 1000);
          if (remainingSec <= 1) return deadlineResult();
          effectiveTimeoutSec = Math.min(timeoutSec, remainingSec);
        }
        if (runProcessImpl) {
          try {
            return normalizeExecResult(
              await runProcessImpl('opencode', args, {
                cwd: workspaceDir,
                env: buildChildEnv(workerEnv),
                timeoutMs: effectiveTimeoutSec * 1000,
                timeoutSec: effectiveTimeoutSec,
                timeout_sec: effectiveTimeoutSec,
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: process.platform !== 'win32',
                signal,
                idleTimeoutSec,
                idle_timeout_sec: idleTimeoutSec,
                onProgress,
              }),
            );
          } catch (err) {
            return {
              exitCode: 127,
              stdout: '',
              stderr: `Failed to spawn opencode: ${err?.message || err}`,
              timedOut: false,
              idleTimedOut: false,
              aborted: false,
              durationMs: 0,
              progress: createNdjsonProgressTracker().snapshot(),
            };
          }
        }
        return runOpenCodeProcess(
          {
            args,
            cwd: workspaceDir,
            timeoutSec: effectiveTimeoutSec,
            env: workerEnv,
            idleTimeoutSec,
            signal,
            onProgress,
            onSpawn: recordChildSpawn,
            onExit: clearChildPids,
          },
          { spawn: spawnImpl, now: nowFn },
        );
      }, semaphoreOpts);
    } catch (err) {
      if (err?.code === 'SEMAPHORE_BUSY' && deadlineAt !== null) {
        return deadlineResult();
      }
      if (err?.code === 'ABORT_ERR' || signal?.aborted) {
        return {
          exitCode: 130,
          stdout: '',
          stderr: 'Aborted',
          timedOut: false,
          idleTimedOut: false,
          aborted: true,
          durationMs: 0,
          progress: createNdjsonProgressTracker().snapshot(),
        };
      }
      throw err;
    }
  }

  async function runTierSequence({
    tiers,
    prompt,
    mode,
    workspaceDir,
    server,
    cfg = null,
    logDir = null,
    taskId = null,
    sessionId = null,
    files = [],
    progressCheckOnTimeout = false,
    progressCheckTimeoutSec = DEFAULT_CODER.progress_check_timeout_sec,
    preferPaid = false,
    deadlineAt = null,
    signal = null,
    idleTimeoutSec = 0,
    onProgress = null,
    levelOffset = 0,
    conversationKey = null,
  }) {
    const attempts = [];
    const fallbackReasons = [];
    const estimatedTokens = estimatePromptTokens(prompt);
    const cooldownLogDir = cfg?.log_dir || logDir || null;
    const effectiveConversationKey = normalizeConversationKey(
      conversationKey ?? resolveConversationKey({}, { defaultConversationId }),
    );
    const variantCacheTtlSec =
      Number.isFinite(Number(cfg?.variant_unavailable_ttl_sec)) &&
      Number(cfg?.variant_unavailable_ttl_sec) >= 0
        ? Number(cfg.variant_unavailable_ttl_sec)
        : DEFAULT_VARIANT_UNAVAILABLE_TTL_SEC;
    const recordSkippedTier = ({
      level: skipLevel,
      label: skipLabel,
      tierId: skipTierId,
      model,
      reason,
      attemptReason = reason,
      fallbackNote = `skipped ${skipLabel}: ${reason}`,
    }) => {
      fallbackReasons.push(fallbackNote);
      attempts.push({
        level: skipLevel,
        name: skipLabel,
        model,
        skipped: true,
        reason: attemptReason,
      });
      if (taskId) {
        stateStore.markAttemptEnd(taskId, {
          tier_id: skipTierId,
          level: skipLevel,
          name: skipLabel,
          phase: mode,
          model,
          ok: false,
          skipped: true,
          reason: attemptReason,
          fallback_reasons: fallbackReasons,
        });
      }
    };
    const safeLevelOffset = Number.isFinite(Number(levelOffset)) && Number(levelOffset) > 0
      ? Math.floor(Number(levelOffset))
      : 0;
    let lastFailure = null;

    const cancelledReturn = () => ({
      ok: false,
      failure: lastFailure,
      attempts,
      fallbackReasons,
      estimatedTokens,
      stoppedEarly: true,
      cancelled: true,
      aborted: true,
      deadlineExceeded: false,
    });
    const deadlineReturn = () => ({
      ok: false,
      failure: lastFailure,
      attempts,
      fallbackReasons,
      estimatedTokens,
      stoppedEarly: true,
      cancelled: false,
      aborted: false,
      deadlineExceeded: true,
      deadlineError: 'Sync deadline exceeded',
    });

    for (let level = 0; level < tiers.length; level++) {
      if (signal?.aborted) return cancelledReturn();
      if (deadlineAt !== null && (deadlineAt - nowFn()) / 1000 <= 1) return deadlineReturn();

      const tier = tiers[level];
      const attemptLevel = level + safeLevelOffset;
      const label = tier.name || `level_${attemptLevel}`;
      const tierId = resolveTierNodeId(mode, attemptLevel);

      if (preferPaid && isFreeTier(tier)) {
        const preferReason = 'prefer_paid enabled';
        recordSkippedTier({
          level,
          label,
          tierId,
          model: formatModelSpec(tier.model, tier.variant),
          reason: preferReason,
        });
        continue;
      }

      // Free-tier cooldown: skip free tiers when this conversation/workspace recently hit
      // a free-usage limit and a non-free fallback tier is still available.
      const cooldown = readFreeTierCooldown(cooldownLogDir, cfg, {
        conversationKey: effectiveConversationKey,
      });
      if (
        isFreeTier(tier) &&
        cooldown &&
        nowFn() < cooldown.until &&
        tiers.slice(level + 1).some((t) => !isFreeTier(t))
      ) {
        const cooldownReason = `free tier cooldown active until ${new Date(cooldown.until).toISOString()}${cooldown.reason ? ` (${cooldown.reason})` : ''}`;
        recordSkippedTier({
          level,
          label,
          tierId,
          model: formatModelSpec(tier.model, tier.variant),
          reason: cooldownReason,
        });
        continue;
      }

      // Context-budget pre-check for fallback entries (never for the primary tier).
      if (level > 0 && tier.max_context_hint && estimatedTokens > Number(tier.max_context_hint) * 0.9) {
        const contextReason = `estimated context exceeds ${tier.max_context_hint}`;
        recordSkippedTier({
          level: attemptLevel,
          label,
          tierId,
          model: formatModelSpec(tier.model, tier.variant),
          reason: contextReason,
          fallbackNote: `skipped ${label}: ${contextReason} (estimated ${estimatedTokens} tokens)`,
        });
        continue;
      }

      let variant = tier.variant;
      let variantRetried = false;
      let attemptTier = tier;
      const initialSpec = formatModelSpec(tier.model, tier.variant);
      if (typeof initialSpec === 'string' && initialSpec.includes('#')) {
        const cacheNow = nowFn();
        if (isVariantUnavailableCached(cooldownLogDir, initialSpec, cacheNow, variantCacheTtlSec)) {
          const strippedModel = stripModelVariant(tier.model);
          const strippedSpec = formatModelSpec(strippedModel, '');
          if (isVariantUnavailableCached(cooldownLogDir, strippedSpec, cacheNow, variantCacheTtlSec)) {
            const cachedReason = `model variant unavailable (cached): ${initialSpec}`;
            recordSkippedTier({
              level,
              label,
              tierId,
              model: initialSpec,
              reason: cachedReason,
            });
            continue;
          }
          fallbackReasons.push(
            `variant_unavailable cached for ${initialSpec}; using ${strippedSpec} without #variant`,
          );
          attemptTier = { ...tier, model: strippedModel, variant: '' };
          variant = '';
          variantRetried = true;
        }
      }

      for (let tryIdx = 0; tryIdx < 2; tryIdx++) {
        if (signal?.aborted) return cancelledReturn();
        let remainingSec = null;
        if (deadlineAt !== null) {
          remainingSec = (deadlineAt - nowFn()) / 1000;
          if (remainingSec <= 1) return deadlineReturn();
        }
        const spec = formatModelSpec(attemptTier.model, variant);
        const requestedTierFiles = Array.isArray(tier.files) ? tier.files : files;
        const tierFiles = isTextOnlyModel(attemptTier.model) ? [] : requestedTierFiles;
        const args = buildRunArgs(mode, spec, server, prompt, sessionId, tierFiles);
        const callEnv =
          server?.mode === 'warm-server' && server.password
            ? { OPENCODE_PASSWORD: server.password }
            : {};
        const baseTimeoutSec = Number(tier.timeout_sec) > 0 ? Number(tier.timeout_sec) : 600;
        const timeoutSec = deadlineAt !== null ? Math.min(baseTimeoutSec, remainingSec) : baseTimeoutSec;
        if (taskId) {
          stateStore.markAttemptStart(taskId, {
            tier_id: tierId,
            level: attemptLevel,
            name: label,
            phase: mode,
            model: spec,
          });
        }
        let res;
        try {
          res = await runSingleOpenCodeCall({
            args,
            workspaceDir,
            timeoutSec,
            env: callEnv,
            signal,
            idleTimeoutSec,
            onProgress,
            deadlineAt,
            taskId,
          });
        } catch (err) {
          if (signal?.aborted || err?.code === 'ABORT_ERR') return cancelledReturn();
          throw err;
        }
        if (res?.deadlineExceeded) return deadlineReturn();
        const parsed = parseOpenCodeJsonOutput(res.stdout);
        if (res.aborted || signal?.aborted) {
          attempts.push({
            level,
            name: label,
            model: spec,
            args,
            exit_code: res.exitCode,
            timed_out: Boolean(res.timedOut),
            idle_timed_out: Boolean(res.idleTimedOut),
            aborted: true,
            duration_ms: res.durationMs,
            ok: false,
            classification: 'aborted',
            reason: 'Aborted',
            session_id: parsed.sessionID || res.progress?.session_id || null,
            text_length: parsed.text.length,
            tokens: parsed.tokens,
            stdout: res.stdout,
            stderr: res.stderr,
          });
          if (taskId) {
            stateStore.markAttemptEnd(taskId, {
              tier_id: tierId,
              level,
              name: label,
              phase: mode,
              model: spec,
              ok: false,
              skipped: false,
              classification: 'aborted',
              reason: 'Aborted',
              duration_ms: res.durationMs,
              exit_code: res.exitCode,
              timed_out: false,
              tokens: parsed.tokens,
              fallback_reasons: fallbackReasons,
            });
          }
          return cancelledReturn();
        }
        const parsedError = parsed.errors.length > 0
          ? parsed.errors.join(' | ')
          : res.idleTimedOut
            ? `Process idle timeout after ${timeoutSec}s`
            : res.timedOut
              ? `Process timed out after ${timeoutSec}s`
              : '';
        const ok = res.exitCode === 0 && !res.timedOut && parsed.errors.length === 0;
        // Never feed raw reasoning events into classification reasons either:
        // JSON stdout contributes only stripped visible text (error events are
        // already captured in parsedError); plain stdout has think tags removed.
        const safeStdout = parsed.isJson ? parsed.text : stripThinkingTags(res.stdout);
        const safeStderr = stripThinkingTags(res.stderr);
        const classification = ok
          ? { shouldFallback: false, category: 'none', reason: 'exit code 0' }
          : classifyError(
              res.timedOut ? 124 : res.exitCode,
              parsedError,
              safeStderr,
              safeStdout,
              res,
            );

        attempts.push({
          level: attemptLevel,
          name: label,
          model: spec,
          args,
          exit_code: res.exitCode,
          timed_out: res.timedOut,
          idle_timed_out: Boolean(res.idleTimedOut),
          duration_ms: res.durationMs,
          ok,
          classification: classification.category,
          reason: classification.reason,
          session_id: parsed.sessionID || res.progress?.session_id || null,
          text_length: parsed.text.length,
          tokens: parsed.tokens,
          stdout: res.stdout,
          stderr: res.stderr,
        });

        if (taskId) {
          stateStore.markAttemptEnd(taskId, {
            tier_id: tierId,
            level: attemptLevel,
            name: label,
            phase: mode,
            model: spec,
            ok,
            skipped: false,
            classification: classification.category,
            reason: classification.reason,
            duration_ms: res.durationMs,
            exit_code: res.exitCode,
            timed_out: res.timedOut,
            tokens: parsed.tokens,
            fallback_reasons: fallbackReasons,
          });
          if (res.progress && typeof res.progress === 'object') {
            try {
              stateStore.updateTaskProgress(taskId, res.progress);
            } catch {
              /* non-fatal */
            }
          }
        }

        if (ok) {
          return {
            ok: true,
            tier: attemptTier,
            tierLabel: label,
            level: attemptLevel,
            spec,
            result: res,
            parsed,
            attempts,
            fallbackReasons,
            estimatedTokens,
            progress: res.progress,
          };
        }

        if (
          isFreeTier(attemptTier) &&
          isFreeTierLimitError(
            [parsedError, parsed.errorText || '', safeStderr, safeStdout].join('\n'),
          )
        ) {
          const failureHaystack = [parsedError, parsed.errorText || '', safeStderr, safeStdout].join('\n');
          const goActive = isGoActiveLimitError(failureHaystack);
          const cooldownOpts = {
            now: nowFn(),
            retryAfterMs: parsed.retryAfterMs,
            reason: parsedError || `free tier limit error on ${spec}`,
          };
          if (goActive) {
            const goActiveSec = clampNumberRange(
              cfg?.free_tier_go_active_cooldown_sec,
              60,
              86400,
              DEFAULT_FREE_TIER_GO_ACTIVE_COOLDOWN_SEC,
            );
            cooldownOpts.durationMs = goActiveSec * 1000;
          } else if (cfg && cfg.free_tier_cooldown_sec !== undefined) {
            const normalSec = clampNumberRange(
              cfg.free_tier_cooldown_sec,
              60,
              86400,
              DEFAULT_FREE_TIER_COOLDOWN_SEC,
            );
            cooldownOpts.defaultCooldownMs = normalSec * 1000;
          }
          if (effectiveConversationKey !== 'global') {
            writeFreeTierCooldown(cooldownLogDir, cfg, cooldownOpts.reason, {
              now: cooldownOpts.now,
              isGoActive: goActive,
              conversationKey: effectiveConversationKey,
            });
          } else {
            writeFreeTierCooldown(cooldownLogDir, cooldownOpts);
          }
        }

        lastFailure = {
          level: attemptLevel,
          tier: attemptTier,
          tierLabel: label,
          spec,
          result: res,
          parsed,
          parsedError,
          classification,
        };

        // Idle timeout with budget remaining and more tiers: fall back instead of stopping.
        const hasMoreTiers = level < tiers.length - 1;
        const budgetRemains =
          deadlineAt === null || (deadlineAt - nowFn()) / 1000 > 1;
        if (res.idleTimedOut && hasMoreTiers && budgetRemains) {
          fallbackReasons.push(`idle_timeout on ${spec}: ${classification.reason}`);
          break;
        }

        // L2 coding timeout: 0-token NDJSON progress by default; LLM check-in only
        // when explicitly configured and enough sync-deadline budget remains.
        if (res.timedOut && progressCheckOnTimeout) {
          const progressMode = cfg?.coder?.progress_check_mode === 'llm' ? 'llm' : 'ndjson';
          const configuredCheckTimeout =
            Number(progressCheckTimeoutSec) > 0
              ? Number(progressCheckTimeoutSec)
              : DEFAULT_CODER.progress_check_timeout_sec;
          const capturedSessionId =
            parsed.sessionID ||
            res.progress?.session_id ||
            (typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null);
          const remainingBudget =
            deadlineAt === null ? Infinity : (deadlineAt - nowFn()) / 1000;
          const progressModelSpec =
            typeof cfg?.coder?.progress_check_model === 'string' &&
            cfg.coder.progress_check_model.trim()
              ? cfg.coder.progress_check_model.trim()
              : DEFAULT_CODER.progress_check_model;
          const ndjsonProgress =
            res.progress && typeof res.progress === 'object'
              ? res.progress
              : extractNdjsonProgress(res.stdout);
          const ndjsonReport = formatNdjsonProgressReport(ndjsonProgress);
          let timeoutCheck;

          if (progressMode === 'llm' && remainingBudget > 15 && capturedSessionId) {
            const checkTimeoutSec =
              deadlineAt !== null
                ? Math.max(1, Math.min(configuredCheckTimeout, remainingBudget - 1))
                : configuredCheckTimeout;
            const checkPrompt = buildProgressCheckPrompt({ timeoutSec, workspaceDir });
            const checkArgs = buildRunArgs('explore', progressModelSpec, server, checkPrompt, capturedSessionId);
            const checkRes = await runSingleOpenCodeCall({
              args: checkArgs,
              workspaceDir,
              timeoutSec: checkTimeoutSec,
              env: callEnv,
              signal,
              idleTimeoutSec,
              onProgress,
              deadlineAt,
              taskId,
            });
            if (checkRes?.deadlineExceeded) return deadlineReturn();
            const parsedCheck = parseOpenCodeJsonOutput(checkRes.stdout);
            const checkOk = checkRes.exitCode === 0 && !checkRes.timedOut && parsedCheck.errors.length === 0;
            const checkError = checkOk
              ? null
              : checkRes.timedOut
                ? `Progress check timed out after ${checkTimeoutSec}s`
                : parsedCheck.errorText ||
                  firstLine(stripThinkingTags(checkRes.stderr)) ||
                  `exit code ${checkRes.exitCode}`;
            attempts.push({
              level: attemptLevel,
              name: `${label}_progress_check`,
              phase: 'progress_check',
              model: progressModelSpec,
              args: checkArgs,
              exit_code: checkRes.exitCode,
              timed_out: checkRes.timedOut,
              duration_ms: checkRes.durationMs,
              ok: checkOk,
              classification: checkOk ? 'none' : checkRes.timedOut ? 'timeout' : 'progress_check_failed',
              reason: checkOk ? 'progress reported' : checkError,
              session_id: parsedCheck.sessionID || capturedSessionId,
              text_length: parsedCheck.text.length,
              tokens: parsedCheck.tokens,
              stdout: checkRes.stdout,
              stderr: checkRes.stderr,
            });
            timeoutCheck = {
              attempted: true,
              mode: 'llm',
              ok: checkOk,
              timed_out: Boolean(checkRes.timedOut),
              timeout_sec: checkTimeoutSec,
              duration_ms: checkRes.durationMs,
              session_id: parsedCheck.sessionID || capturedSessionId,
              model_used: progressModelSpec,
              report: checkOk ? parsedCheck.text.trim() : null,
              error: checkError,
            };
          } else if (progressMode === 'llm' && !capturedSessionId) {
            timeoutCheck = {
              attempted: false,
              mode: 'llm',
              ok: false,
              timed_out: false,
              timeout_sec: configuredCheckTimeout,
              duration_ms: 0,
              session_id: null,
              model_used: progressModelSpec,
              report: null,
              progress: ndjsonProgress,
              error: 'No session_id captured before timeout; unable to query L2 progress.',
            };
          } else if (progressMode === 'llm' && remainingBudget <= 15) {
            timeoutCheck = {
              attempted: false,
              mode: 'llm',
              ok: false,
              timed_out: false,
              timeout_sec: 0,
              duration_ms: 0,
              session_id: capturedSessionId || ndjsonProgress?.session_id || null,
              model_used: null,
              report: ndjsonReport,
              progress: ndjsonProgress,
              error: 'Skipped LLM progress check: remaining sync deadline budget <= 15s',
            };
          } else {
            timeoutCheck = {
              attempted: true,
              mode: 'ndjson',
              ok: true,
              timed_out: false,
              timeout_sec: 0,
              duration_ms: 0,
              session_id: capturedSessionId || ndjsonProgress?.session_id || null,
              model_used: null,
              report: ndjsonReport,
              progress: ndjsonProgress,
              error: null,
            };
          }
          return {
            ok: false,
            failure: lastFailure,
            attempts,
            fallbackReasons,
            estimatedTokens,
            stoppedEarly: true,
            stoppedOnTimeout: true,
            timeoutCheck,
            timeoutSec,
            progress: ndjsonProgress,
          };
        }

        // Variant unavailable: cache the failing spec and retry the same model once
        // without its #variant suffix (covering both tier.variant and embedded model#variant).
        if (classification.category === 'variant_unavailable') {
          recordVariantUnavailableCache(cooldownLogDir, spec, nowFn(), variantCacheTtlSec);
          const hadVariant =
            Boolean(tier.variant) ||
            (typeof tier.model === 'string' && tier.model.includes('#'));
          if (hadVariant && !variantRetried) {
            variantRetried = true;
            const strippedModel = stripModelVariant(tier.model);
            attemptTier = { ...tier, model: strippedModel, variant: '' };
            variant = '';
            fallbackReasons.push(
              `variant_unavailable on ${spec}; retrying ${strippedModel} without #variant`,
            );
            continue;
          }
        }

        if (classification.shouldFallback) {
          fallbackReasons.push(`${classification.category} on ${spec}: ${classification.reason}`);
          break; // move to next fallback tier
        }

        // Non-fallback error: stop immediately instead of burning other tiers.
        return {
          ok: false,
          failure: lastFailure,
          attempts,
          fallbackReasons,
          estimatedTokens,
          stoppedEarly: true,
          progress: res.progress,
        };
      }
    }

    return { ok: false, failure: lastFailure, attempts, fallbackReasons, estimatedTokens, stoppedEarly: false };
  }

  function buildFailureSummary(failure, fallbackReasons) {
    if (!failure) {
      const extra = fallbackReasons && fallbackReasons.length > 0 ? ` (${fallbackReasons.join('; ')})` : '';
      return `No model tier could be executed${extra}.`;
    }
    const { parsedError, parsed, result, spec, classification } = failure;
    const errText =
      stripThinkingTags(parsedError || '') ||
      parsed?.errors?.map((e) => stripThinkingTags(e)).join(' | ') ||
      stripThinkingTags(String(result?.stderr || '')).trim() ||
      String(parsed?.text || '').trim() ||
      `exit code ${result?.exitCode ?? '?'}`;
    const trimmed = errText.length > 800 ? `${errText.slice(0, 797)}...` : errText;
    return `OpenCode execution failed (${spec || 'unknown model'}): [${classification?.category || 'error'}] ${trimmed}`;
  }

  // -------------------------------------------------------------------------
  // Tool 1: route_explore
  // -------------------------------------------------------------------------
  async function routeExplore(input = {}, callOptions = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
    const conversationKey = resolveConversationKey(input, { defaultConversationId });
    const workspaceDir = resolveWorkspace(input.workspace_dir);
    const question = String(input.question ?? '').trim();
    if (!question) {
      return {
        status: 'failed',
        model_used: null,
        fallback_level: 0,
        fallback_reasons: [],
        summary: 'question is required',
        session_id: null,
        log_path: null,
        duration_ms: 0,
      };
    }

    if (input.async === true) {
      return startBackgroundTask({
        tool: 'route_explore',
        input,
        callOptions,
        startInfo: (_taskId, startedAtIso) => ({
          tool: 'route_explore',
          input: { question },
          workspace_dir: workspaceDir,
          initial_tier: 'L1',
          initial_model: formatModelSpec(cfg.explore.model, cfg.explore.variant),
          target_paths: normalizeStringList(input.target_paths),
          ...taskLinkage(input, callOptions),
          log_dir: cfg.log_dir,
          started_at: startedAtIso,
        }),
        run: (innerInput, innerCallOptions) => routeExplore(innerInput, innerCallOptions),
      });
    }

    const autoBackgroundResult = await maybeAutoBackground({
      tool: 'route_explore',
      input,
      callOptions,
      cfg,
      startInfo: (_taskId, startedAtIso) => ({
        tool: 'route_explore',
        input: { question },
        workspace_dir: workspaceDir,
        initial_tier: 'L1',
        initial_model: formatModelSpec(cfg.explore.model, cfg.explore.variant),
        target_paths: normalizeStringList(input.target_paths),
        ...taskLinkage(input, callOptions),
        log_dir: cfg.log_dir,
        started_at: startedAtIso,
      }),
      run: (innerInput, innerCallOptions) => routeExplore(innerInput, innerCallOptions),
    });
    if (autoBackgroundResult) return autoBackgroundResult;

    const dispatch = beginDispatch();
    try {
      const targetPaths = normalizeStringList(input.target_paths);
      const profileOverride = typeof input.profile === 'string' && input.profile.trim() ? input.profile.trim() : null;
      const tiers = tierList(cfg, 'explore', profileOverride);
      const primaryTier = tiers[0] || cfg.explore;
    const requestedMax = Number(input.max_chars);
    const maxChars = Math.min(
      Number.isFinite(requestedMax) && requestedMax > 0 ? Math.floor(requestedMax) : cfg.max_output_chars,
      cfg.max_output_chars,
    );
    const prompt = buildExplorePrompt({ workspaceDir, question, targetPaths });
    const signal = callOptions?.signal || input.signal || null;
    const deadlineAt = computeDeadlineAt(input, callOptions, cfg);
    const preferPaid =
      input.prefer_paid === true ? true : input.prefer_paid === false ? false : Boolean(cfg.prefer_paid);
    const idleTimeoutSec = resolveIdleTimeoutSec(input, callOptions, cfg);
    const onProgress = typeof callOptions?.onProgress === 'function' ? callOptions.onProgress : null;
    const task = stateStore.startTask({
      ...(callOptions?.taskId ? { id: callOptions.taskId } : {}),
      tool: 'route_explore',
      input: { question },
      workspace_dir: workspaceDir,
      initial_tier: 'L1',
      initial_model: formatModelSpec(primaryTier.model, primaryTier.variant),
      target_paths: targetPaths,
      ...taskLinkage(input, callOptions),
      log_dir: cfg.log_dir,
      async: Boolean(callOptions?.asyncTask),
    });
    const server = await detectServerNow(cfg);
    const seq = await runTierSequence({
      tiers,
      prompt,
      mode: 'explore',
      workspaceDir,
      server,
      cfg,
      conversationKey,
      taskId: task.id,
      preferPaid,
      deadlineAt,
      signal,
      idleTimeoutSec,
      onProgress,
    });
    const durationMs = Math.max(0, nowFn() - startedAt);

    let status = seq.ok ? 'ok' : 'failed';
    if (!seq.ok && seq.cancelled) status = 'cancelled';
    const deadlineExceeded = Boolean(seq.deadlineExceeded);
    const cancelled = Boolean(seq.cancelled);
    const modelUsed = seq.ok ? seq.spec : (seq.failure?.spec ?? null);
    const fallbackLevel = seq.ok ? seq.level : (seq.failure?.level ?? 0);
    const summaryText = seq.ok
      ? seq.parsed.text.trim()
      : cancelled
        ? 'Cancelled'
        : deadlineExceeded
          ? 'Sync deadline exceeded'
          : buildFailureSummary(seq.failure, seq.fallbackReasons);
    const sessionId = seq.ok ? seq.parsed.sessionID : null;
    const lastAttempt = [...seq.attempts].reverse().find((a) => !a.skipped);

    const logPath = writeFullLog(cfg.log_dir, 'route_explore', {
      duration_ms: durationMs,
      metadata: {
        task_id: task.id,
        workspace_dir: workspaceDir,
        question,
        profile: profileOverride,
        target_paths: targetPaths,
        max_chars: maxChars,
        server: sanitizeServerInfo(server),
        estimated_prompt_tokens: seq.estimatedTokens,
        status,
        model_used: modelUsed,
        fallback_level: fallbackLevel,
        fallback_reasons: seq.fallbackReasons,
        session_id: sessionId,
        deadline_exceeded: deadlineExceeded,
        cancelled,
      },
      request: prompt,
      attempts: seq.attempts,
      stdout: lastAttempt?.stdout,
      stderr: lastAttempt?.stderr,
    });
    const summary = truncateOutput(summaryText, maxChars, logPath);
    const timedOut = Boolean(!seq.ok && (seq.failure?.result?.timedOut || deadlineExceeded));
    const progress = seq.timeoutCheck?.progress ?? seq.progress ?? null;
    const errorText =
      status === 'ok'
        ? null
        : cancelled
          ? 'Cancelled'
          : deadlineExceeded
            ? 'Sync deadline exceeded'
            : summaryText;

    stateStore.finishTask(task.id, {
      status,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      summary,
      session_id: sessionId,
      modified_files: [],
      progress,
      error: errorText,
      tool: 'route_explore',
      async: Boolean(callOptions?.asyncTask),
      log_path: logPath,
      duration_ms: durationMs,
      timed_out: timedOut,
    });

    lastCall = {
      tool: 'route_explore',
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      duration_ms: durationMs,
      log_path: logPath,
      timestamp: timestamp(),
    };

    const output = {
      status,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      summary,
      session_id: sessionId,
      timed_out: timedOut,
      log_path: logPath,
      duration_ms: durationMs,
      concurrency_mode: dispatch.mode,
      active_concurrency: dispatch.active,
      progress,
    };
    if (cancelled) {
      output.cancelled = true;
      output.aborted = true;
      output.error = errorText;
    }
    if (deadlineExceeded) {
      output.deadline_exceeded = true;
      output.deadlineExceeded = true;
      output.error = errorText;
    }
    return output;
    } finally {
      dispatch.release();
    }
  }

  // -------------------------------------------------------------------------
  // Tool 2: route_implement
  // -------------------------------------------------------------------------
  async function routeImplement(input = {}, callOptions = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
    const conversationKey = resolveConversationKey(input, { defaultConversationId });
    const workspaceDir = resolveWorkspace(input.workspace_dir);
    const spec = String(input.spec ?? '').trim();
    const sessionId = typeof input.session_id === 'string' && input.session_id.trim() ? input.session_id.trim() : null;
    const rawTimeoutSec = input.timeout_sec;
    const timeoutSecOverride =
      rawTimeoutSec !== undefined && rawTimeoutSec !== null && rawTimeoutSec !== '' && Number.isFinite(Number(rawTimeoutSec)) && Number(rawTimeoutSec) > 0
        ? Number(rawTimeoutSec)
        : null;
    const allowedFiles = normalizeStringList(input.allowed_files);
    const verifyCommand = typeof input.verify_command === 'string' ? input.verify_command.trim() : '';
    const profileOverride = typeof input.profile === 'string' && input.profile.trim() ? input.profile.trim() : null;
    const reviewAfterVerify = Boolean(input.review_after_verify);

    if (!spec && !sessionId) {
      return {
        status: 'failed',
        model_used: null,
        fallback_level: 0,
        fallback_reasons: [],
        modified_files: [],
        git_diff_stat: '',
        summary: 'spec or session_id is required',
        verify_exit_code: null,
        verify_errors: '',
        log_path: null,
        duration_ms: 0,
      };
    }

    if (input.async === true) {
      const initialModelTier =
        profileOverride === 'coder_fast'
          ? cfg.coder_fast || DEFAULT_CODER_FAST
          : profileOverride
            ? resolveProfileConfig(cfg, profileOverride, { ...cfg.coder, name: 'coder' }).tier
            : cfg.coder;
      return startBackgroundTask({
        tool: 'route_implement',
        input,
        callOptions,
        startInfo: (_taskId, startedAtIso) => ({
          tool: 'route_implement',
          input: { spec: spec || `[continue session ${sessionId}]` },
          workspace_dir: workspaceDir,
          initial_tier: 'L2',
          initial_model: formatModelSpec(initialModelTier.model, initialModelTier.variant),
          allowed_files: allowedFiles,
          verify_command: verifyCommand || null,
          ...taskLinkage(input, callOptions),
          log_dir: cfg.log_dir,
          started_at: startedAtIso,
          session_id: sessionId,
        }),
        run: (innerInput, innerCallOptions) => routeImplement(innerInput, innerCallOptions),
      });
    }

    const autoBackgroundResult = await maybeAutoBackground({
      tool: 'route_implement',
      input,
      callOptions,
      cfg,
      startInfo: (_taskId, startedAtIso) => {
        const initialModelTier =
          profileOverride === 'coder_fast'
            ? cfg.coder_fast || DEFAULT_CODER_FAST
            : profileOverride
              ? resolveProfileConfig(cfg, profileOverride, { ...cfg.coder, name: 'coder' }).tier
              : cfg.coder;
        return {
          tool: 'route_implement',
          input: { spec: spec || `[continue session ${sessionId}]` },
          workspace_dir: workspaceDir,
          initial_tier: 'L2',
          initial_model: formatModelSpec(initialModelTier.model, initialModelTier.variant),
          allowed_files: allowedFiles,
          verify_command: verifyCommand || null,
          ...taskLinkage(input, callOptions),
          log_dir: cfg.log_dir,
          started_at: startedAtIso,
          session_id: sessionId,
        };
      },
      run: (innerInput, innerCallOptions) => routeImplement(innerInput, innerCallOptions),
    });
    if (autoBackgroundResult) return autoBackgroundResult;

    const dispatch = beginDispatch();
    try {
    const tiers = tierList(cfg, 'implement', profileOverride, timeoutSecOverride);
    const primaryTier = tiers[0] || cfg.coder;
    const maxFixRounds = clampPositiveInt(
      profileOverride === 'coder_fast' ? cfg.coder_fast?.max_fix_rounds : cfg.coder.max_fix_rounds,
      2,
    );
    const progressCheckTimeoutSec = clampPositiveInt(
      cfg.coder.progress_check_timeout_sec,
      DEFAULT_CODER.progress_check_timeout_sec,
    );
    const prompt = sessionId
      ? buildContinuePrompt({
          workspaceDir,
          spec,
          allowedFiles,
          verifyCommand,
          maxFixRounds,
        })
      : buildImplementPrompt({
          workspaceDir,
          spec,
          allowedFiles,
          verifyCommand,
          maxFixRounds,
        });
    const signal = callOptions?.signal || input.signal || null;
    const deadlineAt = computeDeadlineAt(input, callOptions, cfg);
    const preferPaid =
      input.prefer_paid === true ? true : input.prefer_paid === false ? false : Boolean(cfg.prefer_paid);
    const idleTimeoutSec = resolveIdleTimeoutSec(input, callOptions, cfg);
    const onProgress = typeof callOptions?.onProgress === 'function' ? callOptions.onProgress : null;
    const rawQueueTimeout =
      input.queue_timeout_sec !== undefined && input.queue_timeout_sec !== null && input.queue_timeout_sec !== ''
        ? Number(input.queue_timeout_sec)
        : cfg.concurrency?.write_queue_timeout_sec ?? DEFAULT_CONCURRENCY.write_queue_timeout_sec;
    const queueTimeoutMs =
      (Number.isFinite(rawQueueTimeout) && rawQueueTimeout >= 0 ? rawQueueTimeout : 15) * 1000;
    const task = stateStore.startTask({
      ...(callOptions?.taskId ? { id: callOptions.taskId } : {}),
      tool: 'route_implement',
      input: { spec: spec || `[continue session ${sessionId}]` },
      workspace_dir: workspaceDir,
      initial_tier: 'L2',
      initial_model: formatModelSpec(primaryTier.model, primaryTier.variant),
      allowed_files: allowedFiles,
      verify_command: verifyCommand || null,
      ...taskLinkage(input, callOptions),
      log_dir: cfg.log_dir,
      async: Boolean(callOptions?.asyncTask),
      session_id: sessionId,
    });
    const server = await detectServerNow(cfg);

    let seq;
    let status = 'failed';
    let modifiedFiles = [];
    let gitDiffStat = '';
    let verifyExitCode = null;
    let verifyErrors = '';
    let gitStatusRaw = '(not run)';
    let gitDiffRaw = '(not run)';
    let verifyStdout = '';
    let verifyStderr = '';
    let verifyDurationMs = null;

    try {
      await writeSemaphore.run(async () => {
        seq = await runTierSequence({
          tiers,
          prompt,
          mode: 'implement',
          workspaceDir,
          server,
          cfg,
          conversationKey,
          taskId: task.id,
          sessionId,
          progressCheckOnTimeout: true,
          progressCheckTimeoutSec,
          preferPaid,
          deadlineAt,
          signal,
          idleTimeoutSec,
          onProgress,
        });

        if (seq.ok) status = 'ok';
        else if (seq.cancelled) status = 'cancelled';
        else if (seq.stoppedOnTimeout) status = 'timed_out';
        else status = 'failed';

        if (!seq.cancelled && !seq.deadlineExceeded) {
          const gitStatus = await execCommandImpl('git status --short', {
            cwd: workspaceDir,
            timeoutSec: 15,
            env: {},
          });
          gitStatusRaw = [
            gitStatus.stdout || '',
            gitStatus.stderr ? `[stderr]\n${gitStatus.stderr}` : '',
            `[exit_code] ${gitStatus.exitCode}`,
          ].filter(Boolean).join('\n');
          if (gitStatus.exitCode === 0) {
            modifiedFiles = parseGitStatusShort(gitStatus.stdout);
          }

          const gitDiff = await execCommandImpl('git diff --stat', {
            cwd: workspaceDir,
            timeoutSec: 15,
            env: {},
          });
          gitDiffRaw = [
            gitDiff.stdout || '',
            gitDiff.stderr ? `[stderr]\n${gitDiff.stderr}` : '',
            `[exit_code] ${gitDiff.exitCode}`,
          ].filter(Boolean).join('\n');
          if (gitDiff.exitCode === 0) {
            gitDiffStat = String(gitDiff.stdout || '').trim();
          }
        }

        if (verifyCommand && !seq.stoppedOnTimeout && !seq.cancelled && !seq.deadlineExceeded) {
          const verifyTimeout = clampPositiveInt(cfg.verify?.timeout_sec, DEFAULT_VERIFY.timeout_sec);
          const vres = await execCommandImpl(verifyCommand, {
            cwd: workspaceDir,
            timeoutSec: verifyTimeout,
            env: {},
            signal,
          });
          verifyExitCode = vres.timedOut ? 124 : vres.exitCode;
          verifyStdout = vres.stdout || '';
          verifyStderr = vres.stderr || '';
          verifyDurationMs = vres.durationMs ?? null;
          if (verifyExitCode !== 0) {
            if (seq.ok) status = 'verify_failed';
            verifyErrors = extractVerifyErrors(verifyStdout, verifyStderr, 800);
            if (vres.timedOut) {
              const timeoutLine = `verify command timed out after ${verifyTimeout}s`;
              verifyErrors = verifyErrors
                ? (verifyErrors.toLowerCase().includes('timed out') ? verifyErrors : `${verifyErrors}\n${timeoutLine}`)
                : timeoutLine;
            }
          }
        }
      }, { timeoutMs: queueTimeoutMs, signal, taskId: task.id, label: 'route_implement' });
    } catch (err) {
      if (err?.code === 'SEMAPHORE_BUSY' || err?.code === 'ABORT_ERR') {
        const isAbort = err.code === 'ABORT_ERR';
        const lockResult = isAbort
          ? {
              status: 'cancelled',
              aborted: true,
              task_id: task.id,
              error: err.message,
            }
          : {
              status: 'busy',
              task_id: task.id,
              error: err.message,
              busy_holders: (Array.isArray(err.holders) ? err.holders : [])
                .map((h) => h.taskId)
                .filter(Boolean),
              active_writes: err.active,
              max_parallel_writes: err.limit,
              queued_ms: err.waitedMs,
            };
        const durationMs = Math.max(0, nowFn() - startedAt);
        stateStore.finishTask(task.id, {
          status: lockResult.status,
          summary: err.message,
          session_id: sessionId,
          modified_files: [],
          progress: null,
          error: err.message,
          tool: 'route_implement',
          async: Boolean(callOptions?.asyncTask),
          log_path: null,
          duration_ms: durationMs,
        });
        return lockResult;
      }
      throw err;
    }

    const modelUsed = seq.ok ? seq.spec : (seq.failure?.spec ?? null);
    const fallbackLevel = seq.ok ? seq.level : (seq.failure?.level ?? 0);
    const cancelled = Boolean(seq.cancelled);
    const deadlineExceeded = Boolean(seq.deadlineExceeded);
    let summaryText;
    if (seq.ok) {
      summaryText = seq.parsed.text.trim();
    } else if (seq.stoppedOnTimeout) {
      const check = seq.timeoutCheck || {};
      const sid = check.session_id || null;
      const lines = [`L2 timed out after ${seq.timeoutSec}s${sid ? ` (session_id: ${sid})` : ''}.`];
      if (check.ok && check.report) {
        lines.push('', '## L2 Progress Report', check.report);
      } else {
        lines.push('', `Progress check failed: ${check.error || 'unavailable'}.`);
      }
      if (sid) {
        lines.push(
          '',
          `[L0 Decision Required] Continue this session via route_implement(session_id="${sid}", timeout_sec=...) with optional follow-up spec, or stop/take over.`,
        );
      } else {
        lines.push(
          '',
          '[L0 Decision Required] Inspect modified_files and log_path to decide whether to re-dispatch or take over.',
        );
      }
      summaryText = lines.join('\n');
    } else if (seq.cancelled) {
      summaryText = 'Cancelled';
    } else if (seq.deadlineExceeded) {
      summaryText = 'Sync deadline exceeded';
    } else {
      summaryText = buildFailureSummary(seq.failure, seq.fallbackReasons);
    }

    let reviewResult = null;
    if (reviewAfterVerify && status === 'ok') {
      reviewResult = await routeReview({
        mode: 'diff_review',
        content: spec || `[continue session ${sessionId}]`,
        workspace_dir: workspaceDir,
        target_paths: modifiedFiles.length > 0 ? modifiedFiles : allowedFiles,
        strictness: 'adversarial',
        parent_task_id: task.id,
        prefer_paid: input.prefer_paid,
      });
    }

    const durationMs = Math.max(0, nowFn() - startedAt);
    const lastAttempt = [...seq.attempts].reverse().find((a) => !a.skipped);
    const extraSections = [
      `## git status --short\n${gitStatusRaw}`,
      `## git diff --stat\n${gitDiffRaw}`,
    ];
    if (seq.stoppedOnTimeout && seq.timeoutCheck) {
      extraSections.push(`## L2 timeout progress_check\n${JSON.stringify(seq.timeoutCheck, null, 2)}`);
    }
    if (verifyCommand) {
      extraSections.push(
        `## verify command: ${verifyCommand}\nexit_code: ${verifyExitCode}\nduration_ms: ${verifyDurationMs}\n--- stdout ---\n${verifyStdout}\n--- stderr ---\n${verifyStderr}`,
      );
    } else {
      extraSections.push('## verify command\n(none)');
    }
    if (reviewResult) {
      extraSections.push(`## L3 Critic review_after_verify\n${JSON.stringify(reviewResult, null, 2)}`);
    }

    const finalSessionId =
      sessionId ||
      seq.timeoutCheck?.session_id ||
      seq.progress?.session_id ||
      (seq.ok ? seq.parsed?.sessionID : seq.failure?.parsed?.sessionID) ||
      null;
    const progress = seq.timeoutCheck?.progress ?? seq.progress ?? null;
    const timedOut = Boolean(!seq.ok && (seq.failure?.result?.timedOut || deadlineExceeded));
    const errorText =
      status === 'ok'
        ? null
        : cancelled
          ? 'Cancelled'
          : deadlineExceeded
            ? 'Sync deadline exceeded'
            : verifyErrors || summaryText;

    const logPath = writeFullLog(cfg.log_dir, 'route_implement', {
      duration_ms: durationMs,
      metadata: {
        task_id: task.id,
        workspace_dir: workspaceDir,
        spec,
        session_id: finalSessionId,
        timeout_sec_override: timeoutSecOverride,
        profile: profileOverride,
        allowed_files: allowedFiles,
        verify_command: verifyCommand || null,
        review_after_verify: reviewAfterVerify,
        server: sanitizeServerInfo(server),
        estimated_prompt_tokens: seq.estimatedTokens,
        status,
        timed_out: timedOut,
        deadline_exceeded: deadlineExceeded,
        cancelled,
        progress_check: seq.timeoutCheck || null,
        model_used: modelUsed,
        fallback_level: fallbackLevel,
        fallback_reasons: seq.fallbackReasons,
        modified_files: modifiedFiles,
        verify_exit_code: verifyExitCode,
        verify_duration_ms: verifyDurationMs,
        review_verdict: reviewResult?.verdict ?? null,
      },
      request: prompt,
      attempts: seq.attempts,
      extra: extraSections.join('\n\n'),
      stdout: lastAttempt?.stdout,
      stderr: lastAttempt?.stderr,
    });

    const summary = truncateOutput(summaryText, cfg.max_output_chars, logPath);

    stateStore.finishTask(task.id, {
      status,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      modified_files: modifiedFiles,
      git_diff_stat: gitDiffStat,
      verify_exit_code: verifyExitCode,
      verify_errors: verifyErrors,
      summary,
      session_id: finalSessionId,
      progress,
      error: errorText,
      tool: 'route_implement',
      async: Boolean(callOptions?.asyncTask),
      log_path: logPath,
      duration_ms: durationMs,
      timed_out: timedOut,
      verdict: reviewResult?.verdict ?? null,
      review: reviewResult,
    });

    lastCall = {
      tool: 'route_implement',
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      duration_ms: durationMs,
      log_path: logPath,
      timestamp: timestamp(),
    };

    const output = {
      status,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      modified_files: modifiedFiles,
      git_diff_stat: gitDiffStat,
      summary,
      session_id: finalSessionId,
      verify_exit_code: verifyExitCode,
      verify_errors: verifyErrors,
      log_path: logPath,
      duration_ms: durationMs,
      progress,
    };
    if (seq.stoppedOnTimeout) {
      output.timed_out = true;
      output.progress_check = seq.timeoutCheck;
    }
    if (cancelled) {
      output.status = 'cancelled';
      output.cancelled = true;
      output.aborted = true;
      output.error = errorText;
    }
    if (deadlineExceeded) {
      output.deadline_exceeded = true;
      output.deadlineExceeded = true;
      output.timed_out = true;
      output.error = errorText;
    }
    if (reviewResult) {
      output.review = reviewResult;
    }
    return output;
    } finally {
      dispatch.release();
    }
  }

  // -------------------------------------------------------------------------
  // Tool 3: route_verify
  // -------------------------------------------------------------------------
  async function routeVerify(input = {}, callOptions = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
    const conversationKey = resolveConversationKey(input, { defaultConversationId });
    const workspaceDir = resolveWorkspace(input.workspace_dir);
    const commandOrGoal = String(input.command_or_goal ?? '').trim();
    if (!commandOrGoal) {
      return {
        status: 'failed',
        source: 'none',
        model_used: null,
        fallback_level: 0,
        fallback_reasons: [],
        exit_code: null,
        escalated: false,
        summary: 'command_or_goal is required',
        log_path: null,
        duration_ms: 0,
      };
    }

    let server = null;
    const commandLike = looksLikeShellCommand(commandOrGoal);
    const verifyTimeoutSec = clampPositiveInt(cfg.verify?.timeout_sec, DEFAULT_VERIFY.timeout_sec);
    const maxFixRounds = clampPositiveInt(cfg.coder.max_fix_rounds, 2);
    const signal = callOptions?.signal || input.signal || null;
    const deadlineAt = computeDeadlineAt(input, callOptions, cfg);
    const preferPaid =
      input.prefer_paid === true ? true : input.prefer_paid === false ? false : Boolean(cfg.prefer_paid);
    const idleTimeoutSec = resolveIdleTimeoutSec(input, callOptions, cfg);
    const onProgress = typeof callOptions?.onProgress === 'function' ? callOptions.onProgress : null;

    const task = stateStore.startTask({
      ...(callOptions?.taskId ? { id: callOptions.taskId } : {}),
      tool: 'route_verify',
      input: { command_or_goal: commandOrGoal },
      workspace_dir: workspaceDir,
      initial_tier: commandLike ? 'shell' : 'L1',
      initial_model: commandLike ? 'Direct Shell' : formatModelSpec(cfg.explore.model, cfg.explore.variant),
      verify_command: commandLike ? commandOrGoal : null,
      ...taskLinkage(input, callOptions),
      log_dir: cfg.log_dir,
      async: Boolean(callOptions?.asyncTask),
    });

    let direct = null;
    let exitCode = null;

    if (commandLike) {
      direct = await execCommandImpl(commandOrGoal, {
        cwd: workspaceDir,
        timeoutSec: verifyTimeoutSec,
        env: {},
        signal,
      });
      exitCode = direct.timedOut ? 124 : direct.exitCode;

      if (!direct.timedOut && direct.exitCode === 0) {
        // Fast path: shell command passed, zero model tokens spent.
        const durationMs = Math.max(0, nowFn() - startedAt);
        const logPath = writeFullLog(cfg.log_dir, 'route_verify', {
          duration_ms: durationMs,
          metadata: {
            task_id: task.id,
            workspace_dir: workspaceDir,
            command_or_goal: commandOrGoal,
            mode: 'direct-shell',
            exit_code: 0,
            server: null,
            model_used: null,
          },
          request: commandOrGoal,
          extra: `## direct command\ncommand: ${commandOrGoal}\nexit_code: 0\nduration_ms: ${direct.durationMs}\n--- stdout ---\n${direct.stdout || ''}\n--- stderr ---\n${direct.stderr || ''}`,
          stdout: direct.stdout || '',
          stderr: direct.stderr || '',
        });
        const summary = truncateOutput(
          `Verification passed (exit 0) in ${formatDuration(direct.durationMs)}: ${commandOrGoal}`,
          cfg.max_output_chars,
          logPath,
        );
        stateStore.finishTask(task.id, {
          status: 'passed',
          source: 'shell',
          model_used: null,
          fallback_level: 0,
          fallback_reasons: [],
          verify_exit_code: 0,
          escalated: false,
          summary,
          session_id: null,
          modified_files: [],
          progress: null,
          error: null,
          tool: 'route_verify',
          async: Boolean(callOptions?.asyncTask),
          log_path: logPath,
          duration_ms: durationMs,
        });
        lastCall = {
          tool: 'route_verify',
          model_used: null,
          fallback_level: 0,
          duration_ms: durationMs,
          log_path: logPath,
          timestamp: timestamp(),
        };
        return {
          status: 'passed',
          source: 'shell',
          model_used: null,
          fallback_level: 0,
          fallback_reasons: [],
          exit_code: 0,
          escalated: false,
          summary,
          log_path: logPath,
          duration_ms: durationMs,
        };
      }
    }

    const dispatch = beginDispatch();
    try {
    server = await detectServerNow(cfg);
    // L1: explore tier compresses logs / assesses the goal.
    const evidenceBlock = buildVerifyEvidence({ commandLike, commandOrGoal, exitCode, direct });
    const explorePrompt = buildExploreAnalysisPrompt({ workspaceDir, evidenceBlock });
    const exploreSeq = await runTierSequence({
      tiers: tierList(cfg, 'explore'),
      prompt: explorePrompt,
      mode: 'explore',
      workspaceDir,
      server,
      cfg,
      conversationKey,
      taskId: task.id,
      preferPaid,
      deadlineAt,
      signal,
      idleTimeoutSec,
      onProgress,
    });

    const combinedAttempts = [...exploreSeq.attempts];
    const fallbackReasons = [...exploreSeq.fallbackReasons];
    let finalPrompt = explorePrompt;

    let status = 'failed';
    let source = 'explore';
    let modelUsed = exploreSeq.ok ? exploreSeq.spec : null;
    let fallbackLevel = exploreSeq.ok ? exploreSeq.level : 0;
    let finalText = '';
    let escalated = false;

    const l1Text = exploreSeq.ok ? exploreSeq.parsed.text.trim() : '';
    const needsDeepDiagnosis = exploreSeq.ok && /\bNEEDS_DEEP_DIAGNOSIS\b/i.test(l1Text);

    if (exploreSeq.ok && l1Text && !needsDeepDiagnosis) {
      status = 'diagnosed';
      finalText = l1Text;
    } else if (exploreSeq.cancelled || exploreSeq.deadlineExceeded) {
      status = exploreSeq.cancelled ? 'cancelled' : 'failed';
      finalText = exploreSeq.cancelled ? 'Cancelled' : 'Sync deadline exceeded';
    } else {
      // L2 escalation: explore failed, returned nothing, or requested deep diagnosis.
      escalated = true;
      source = 'coder';
      const l1Context = l1Text || buildFailureSummary(exploreSeq.failure, exploreSeq.fallbackReasons);
      const coderPrompt = buildCoderEscalationPrompt({
        workspaceDir,
        evidenceBlock,
        commandLike,
        commandOrGoal,
        l1Text: l1Context,
        maxFixRounds,
      });
      finalPrompt = coderPrompt;
      const coderSeq = await runTierSequence({
        tiers: tierList(cfg, 'implement'),
        prompt: coderPrompt,
        mode: 'implement',
        workspaceDir,
        server,
        cfg,
        conversationKey,
        taskId: task.id,
        preferPaid,
        deadlineAt,
        signal,
        idleTimeoutSec,
        onProgress,
      });
      combinedAttempts.push(...coderSeq.attempts);
      fallbackReasons.push(...coderSeq.fallbackReasons);

      if (coderSeq.ok) {
        status = 'diagnosed';
        modelUsed = coderSeq.spec;
        fallbackLevel = coderSeq.level;
        finalText = coderSeq.parsed.text.trim() || l1Text || 'Escalation finished but the model returned no summary.';
      } else {
        status = 'failed';
        modelUsed = coderSeq.failure?.spec ?? null;
        fallbackLevel = coderSeq.failure?.level ?? 0;
        finalText = buildFailureSummary(coderSeq.failure, coderSeq.fallbackReasons);
      }
    }

    const durationMs = Math.max(0, nowFn() - startedAt);
    const lastAttempt = [...combinedAttempts].reverse().find((a) => !a.skipped);
    const extraDirect = commandLike
      ? [
          '## direct shell run',
          `command: ${commandOrGoal}`,
          `exit_code: ${exitCode}`,
          `timed_out: ${Boolean(direct?.timedOut)}`,
          `duration_ms: ${direct?.durationMs}`,
          `--- stdout ---\n${direct?.stdout || ''}`,
          `--- stderr ---\n${direct?.stderr || ''}`,
        ].join('\n')
      : '## direct shell run\n(not a shell command; interpreted as a verification goal)';

    const logPath = writeFullLog(cfg.log_dir, 'route_verify', {
      duration_ms: durationMs,
      metadata: {
        task_id: task.id,
        workspace_dir: workspaceDir,
        command_or_goal: commandOrGoal,
        command_like: commandLike,
        direct_exit_code: exitCode,
        direct_timed_out: Boolean(direct?.timedOut),
        direct_duration_ms: direct?.durationMs ?? null,
        server: sanitizeServerInfo(server),
        status,
        source,
        escalated,
        model_used: modelUsed,
        fallback_level: fallbackLevel,
        fallback_reasons: fallbackReasons,
        l1_ok: exploreSeq.ok,
        l1_model: exploreSeq.ok ? exploreSeq.spec : null,
        l1_fallback_level: exploreSeq.ok ? exploreSeq.level : null,
      },
      request: finalPrompt,
      attempts: combinedAttempts,
      extra: extraDirect,
      stdout: lastAttempt?.stdout,
      stderr: lastAttempt?.stderr,
    });

    const summary = truncateOutput(
      finalText || (status === 'failed' ? 'Verification analysis failed.' : ''),
      cfg.max_output_chars,
      logPath,
    );
    const finalSessionId =
      (exploreSeq.ok ? exploreSeq.parsed?.sessionID : exploreSeq.failure?.parsed?.sessionID) ||
      exploreSeq.progress?.session_id ||
      null;
    const progress =
      exploreSeq.timeoutCheck?.progress ??
      exploreSeq.progress ??
      combinedAttempts.find((a) => a && a.progress)?.progress ??
      null;
    const errorText = status === 'passed' || status === 'diagnosed' ? null : summary;

    stateStore.finishTask(task.id, {
      status,
      source,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: fallbackReasons,
      verify_exit_code: exitCode,
      escalated,
      summary,
      session_id: finalSessionId,
      modified_files: [],
      progress,
      error: errorText,
      tool: 'route_verify',
      async: Boolean(callOptions?.asyncTask),
      log_path: logPath,
      duration_ms: durationMs,
    });

    lastCall = {
      tool: 'route_verify',
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      duration_ms: durationMs,
      log_path: logPath,
      timestamp: timestamp(),
    };

    return {
      status,
      source,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: fallbackReasons,
      exit_code: exitCode,
      escalated,
      summary,
      log_path: logPath,
      duration_ms: durationMs,
      concurrency_mode: dispatch.mode,
      active_concurrency: dispatch.active,
    };
    } finally {
      dispatch.release();
    }
  }

  // -------------------------------------------------------------------------
  // Tool 4: route_review (L3 Critic — Heterogeneous Adversarial Reviewer)
  // -------------------------------------------------------------------------
  async function routeReview(input = {}, callOptions = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
    const conversationKey = resolveConversationKey(input, { defaultConversationId });
    const workspaceDir = resolveWorkspace(input.workspace_dir);
    const mode = typeof input.mode === 'string' ? input.mode.trim() : '';
    const content = String(input.content ?? '').trim();
    const validModes = new Set(['spec_review', 'diff_review', 'doc_review']);

    if (!validModes.has(mode)) {
      return {
        status: 'failed',
        verdict: 'BLOCK',
        model_used: null,
        fallback_level: 0,
        fallback_reasons: [],
        blocking_issues: [],
        blind_spots: [],
        alternative_approach: null,
        summary: 'mode must be one of: spec_review, diff_review, doc_review',
        log_path: null,
        raw_log_path: null,
        duration_ms: 0,
      };
    }
    if (!content) {
      return {
        status: 'failed',
        verdict: 'BLOCK',
        model_used: null,
        fallback_level: 0,
        fallback_reasons: [],
        blocking_issues: [],
        blind_spots: [],
        alternative_approach: null,
        summary: 'content is required',
        log_path: null,
        raw_log_path: null,
        duration_ms: 0,
      };
    }

    const targetPaths = normalizeStringList(input.target_paths);
    const focusAreas = normalizeStringList(input.focus_areas);
    const attachments = normalizeStringList(input.attachments);
    const multimodalMode = normalizeMultimodalMode(
      input.multimodal !== undefined ? input.multimodal : input.multimodal_mode,
    );
    const strictness = input.strictness === 'normal' ? 'normal' : 'adversarial';
    const diffRef = typeof input.diff_ref === 'string' ? input.diff_ref.trim() : '';
    const parentTaskId =
      (typeof input.parent_task_id === 'string' && input.parent_task_id.trim()) ||
      (typeof callOptions?.parentTaskId === 'string' && callOptions.parentTaskId.trim()) ||
      null;

    if (input.async === true) {
      return startBackgroundTask({
        tool: 'route_review',
        input,
        callOptions,
        startInfo: (_taskId, startedAtIso) => ({
          tool: 'route_review',
          input: { mode, content },
          workspace_dir: workspaceDir,
          initial_tier: 'L3',
          initial_model: formatModelSpec(cfg.critic.model, cfg.critic.variant),
          target_paths: targetPaths,
          parent_task_id: parentTaskId,
          review_mode: mode,
          ...taskLinkage(input, callOptions),
          log_dir: cfg.log_dir,
          started_at: startedAtIso,
        }),
        run: (innerInput, innerCallOptions) => routeReview(innerInput, innerCallOptions),
      });
    }

    const autoBackgroundResult = await maybeAutoBackground({
      tool: 'route_review',
      input,
      callOptions,
      cfg,
      startInfo: (_taskId, startedAtIso) => ({
        tool: 'route_review',
        input: { mode, content },
        workspace_dir: workspaceDir,
        initial_tier: 'L3',
        initial_model: formatModelSpec(cfg.critic.model, cfg.critic.variant),
        target_paths: targetPaths,
        parent_task_id: parentTaskId,
        review_mode: mode,
        ...taskLinkage(input, callOptions),
        log_dir: cfg.log_dir,
        started_at: startedAtIso,
      }),
      run: (innerInput, innerCallOptions) => routeReview(innerInput, innerCallOptions),
    });
    if (autoBackgroundResult) return autoBackgroundResult;

    let diffText = '';
    let untrackedFrontendFiles = [];
    if (mode === 'diff_review') {
      const safeRef = diffRef && /^[a-zA-Z0-9._/^~:-]+$/.test(diffRef) ? diffRef : '';
      const diffCmd = safeRef ? `git diff ${safeRef}` : 'git diff HEAD';
      const diffRes = await execCommandImpl(diffCmd, {
        cwd: workspaceDir,
        timeoutSec: 20,
        env: {},
      });
      if (diffRes.exitCode === 0 && diffRes.stdout) {
        diffText = diffRes.stdout;
      } else if (!safeRef) {
        const fallbackDiff = await execCommandImpl('git diff', {
          cwd: workspaceDir,
          timeoutSec: 20,
          env: {},
        });
        if (fallbackDiff.exitCode === 0) diffText = fallbackDiff.stdout || '';
      }

      // Best-effort untracked file detection so new frontend files created
      // outside staged/HEAD diffs still trigger multimodal review.
      const untrackedCandidates = [];
      try {
        const untrackedRes = await execCommandImpl('git ls-files --others --exclude-standard', {
          cwd: workspaceDir,
          timeoutSec: 15,
          env: {},
        });
        if (untrackedRes?.exitCode === 0 && untrackedRes.stdout) {
          for (const line of String(untrackedRes.stdout).split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed) untrackedCandidates.push(trimmed);
          }
        }
      } catch {
        // Non-fatal: untracked inspection is best-effort.
      }
      for (const tp of targetPaths) {
        if (!FRONTEND_EXTENSIONS.has(path.extname(tp).toLowerCase())) continue;
        if (diffText && diffText.includes(tp)) continue;
        try {
          if (fs.statSync(path.resolve(workspaceDir, expandHome(tp))).isFile()) {
            untrackedCandidates.push(tp);
          }
        } catch {
          /* missing file; ignore */
        }
      }
      untrackedFrontendFiles = scanUntrackedFrontendFiles(workspaceDir, untrackedCandidates);
    }

    const classification = classifyReviewMultimodal({
      mode,
      content,
      targetPaths,
      attachments,
      diffText,
      multimodalMode,
      untrackedFiles: untrackedFrontendFiles,
    });
    const { existingFiles: existingAssetFiles, unresolvedFiles } = resolveExistingFiles(
      workspaceDir,
      classification.allAssets,
    );

    const tiers = tierList(cfg, 'critic');
    const primaryTier = tiers[0] || cfg.critic;
    const signal = callOptions?.signal || input.signal || null;
    const deadlineAt = computeDeadlineAt(input, callOptions, cfg);
    const preferPaid =
      input.prefer_paid === true ? true : input.prefer_paid === false ? false : Boolean(cfg.prefer_paid);
    const idleTimeoutSec = resolveIdleTimeoutSec(input, callOptions, cfg);
    const onProgress = typeof callOptions?.onProgress === 'function' ? callOptions.onProgress : null;
    const criticMultimodalTier = {
      ...DEFAULT_CRITIC.multimodal,
      ...(cfg.critic.multimodal && typeof cfg.critic.multimodal === 'object' && !Array.isArray(cfg.critic.multimodal)
        ? cfg.critic.multimodal
        : {}),
    };
    const initialTier = classification.route === 'multimodal_direct' ? criticMultimodalTier : primaryTier;

    const task = stateStore.startTask({
      ...(callOptions?.taskId ? { id: callOptions.taskId } : {}),
      tool: 'route_review',
      input: { mode, content },
      workspace_dir: workspaceDir,
      initial_tier: 'L3',
      initial_model: formatModelSpec(initialTier.model, initialTier.variant),
      target_paths: targetPaths,
      parent_task_id: parentTaskId,
      review_mode: mode,
      ...taskLinkage(input, callOptions),
      log_dir: cfg.log_dir,
      async: Boolean(callOptions?.asyncTask),
    });

    const server = await detectServerNow(cfg);
    const dispatch = beginDispatch();
    try {

    // L4 Review Scout (Muse Ember): on-demand heterogeneous read-only evidence pack
    // before L3 Critic on large diffs / multi-file reviews / long specs.
    const scoutCfg = cfg.review_scout || DEFAULT_REVIEW_SCOUT;
    const autoTriggerScout =
      scoutCfg.enabled !== false &&
      (diffText.length >= scoutCfg.auto_trigger_diff_chars ||
        content.length >= scoutCfg.auto_trigger_content_chars ||
        targetPaths.length >= scoutCfg.auto_trigger_min_files);
    const shouldUseScout =
      typeof input.use_scout === 'boolean' ? input.use_scout : autoTriggerScout;

    let scoutEvidence = '';
    let multimodalEvidence = '';
    let scoutMeta = null;
    let multimodalScoutMeta = null;
    const scoutAttempts = [];
    const scoutRuns = [];

    const runScout = async ({ multimodalAssist = false, files = [] } = {}) => {
      const scoutStartedAt = nowFn();
      const scoutPrompt = buildReviewScoutPrompt({
        workspaceDir,
        mode,
        content,
        targetPaths,
        focusAreas,
        diffText,
        multimodalAssist,
        attachmentFiles: files,
      });
      const scoutSeq = await runTierSequence({
        tiers: tierList(cfg, 'review_scout'),
        prompt: scoutPrompt,
        mode: 'review_scout',
        workspaceDir,
        server,
        cfg,
        conversationKey,
        taskId: task.id,
        files,
        preferPaid,
        deadlineAt,
        signal,
        idleTimeoutSec,
        onProgress,
      });
      scoutAttempts.push(...scoutSeq.attempts);
      const scoutText = scoutSeq.ok ? scoutSeq.parsed.text.trim() : '';
      const scoutOk = Boolean(scoutSeq.ok && scoutText);
      const meta = {
        triggered: true,
        multimodal_assist: Boolean(multimodalAssist),
        ok: scoutOk,
        model_used: scoutSeq.ok ? scoutSeq.spec : (scoutSeq.failure?.spec ?? null),
        fallback_level: scoutSeq.ok ? scoutSeq.level : (scoutSeq.failure?.level ?? 0),
        fallback_reasons: scoutSeq.fallbackReasons,
        timed_out: Boolean(!scoutSeq.ok && scoutSeq.failure?.result?.timedOut),
        duration_ms: Math.max(0, nowFn() - scoutStartedAt),
        error: scoutOk ? null : buildFailureSummary(scoutSeq.failure, scoutSeq.fallbackReasons),
      };
      scoutRuns.push(meta);
      return { ok: scoutOk, text: scoutOk ? scoutText : '', meta };
    };

    const unreviewedReason = '多模态内容未评审（Kimi-K3.1-Pro#High 与 L4 均不可用，本次仅评审纯文本部分）';
    const unreviewedTag = '[多模态内容未评审]';
    const unreviewedPromptNote =
      '多模态内容未评审：Kimi-K3.1-Pro#High 与 L4 均不可用，请仅基于纯文本评审，并在 blind_spots 中注明。';
    let multimodalUnreviewed = false;
    let prompt = '';
    let seq;

    if (classification.route === 'multimodal_direct') {
      if (shouldUseScout) {
        const run = await runScout({ multimodalAssist: false, files: [] });
        if (run.ok) scoutEvidence = run.text;
        scoutMeta = run.meta;
      }

      prompt = buildReviewPrompt({
        workspaceDir,
        mode,
        content,
        targetPaths,
        focusAreas,
        strictness,
        diffText,
        scoutEvidence,
        attachmentFiles: existingAssetFiles,
      });

      seq = await runTierSequence({
        tiers: [criticMultimodalTier],
        prompt,
        mode: 'review',
        workspaceDir,
        server,
        cfg,
        conversationKey,
        taskId: task.id,
        files: existingAssetFiles,
        preferPaid,
        deadlineAt,
        signal,
        idleTimeoutSec,
        onProgress,
      });

      if (!seq.ok) {
        const kimiFailureReasons = Array.isArray(seq.fallbackReasons) ? [...seq.fallbackReasons] : [];
        const primaryFailureSummary = buildFailureSummary(seq.failure, seq.fallbackReasons);
        const canRunMultimodalScout = input.use_scout !== false && scoutCfg.enabled !== false;
        if (canRunMultimodalScout) {
          const run = await runScout({ multimodalAssist: true, files: existingAssetFiles });
          multimodalScoutMeta = run.meta;
          scoutMeta = run.meta;
          if (run.ok) multimodalEvidence = run.text;
        }
        multimodalUnreviewed = !multimodalEvidence;
        if (!multimodalEvidence) {
          multimodalScoutMeta = multimodalScoutMeta || {
            triggered: false,
            multimodal_assist: true,
            ok: false,
            model_used: null,
            fallback_level: 0,
            fallback_reasons: [],
            timed_out: false,
            duration_ms: 0,
            error: canRunMultimodalScout
              ? 'no multimodal description obtained'
              : (input.use_scout === false ? 'skipped by use_scout=false' : 'review_scout disabled'),
          };
          scoutMeta = scoutMeta || multimodalScoutMeta;
        }

        prompt = buildReviewPrompt({
          workspaceDir,
          mode,
          content,
          targetPaths,
          focusAreas,
          strictness,
          diffText,
          scoutEvidence: multimodalEvidence || scoutEvidence,
          multimodalNote: multimodalUnreviewed ? unreviewedPromptNote : '',
        });

        seq = await runTierSequence({
          tiers: [primaryTier],
          prompt,
          mode: 'review',
          workspaceDir,
          server,
          cfg,
          conversationKey,
          taskId: task.id,
          files: [],
          levelOffset: 1,
          preferPaid,
          deadlineAt,
          signal,
          idleTimeoutSec,
          onProgress,
        });
        const degradedReasons = Array.isArray(seq.fallbackReasons) ? seq.fallbackReasons : [];
        seq.fallbackReasons = [
          `multimodal primary failed (${primaryFailureSummary}); degraded to L4 multimodal assist + GLM-5.3#Max`,
          ...kimiFailureReasons,
          ...degradedReasons,
        ];
      }
    } else if (classification.route === 'l4_assist_text') {
      let l4Ok = false;
      if (input.use_scout !== false && scoutCfg.enabled !== false) {
        const run = await runScout({ multimodalAssist: true, files: existingAssetFiles });
        l4Ok = run.ok;
        if (run.ok) multimodalEvidence = run.text;
        scoutMeta = run.meta;
      } else {
        scoutMeta = {
          triggered: false,
          multimodal_assist: true,
          ok: false,
          model_used: null,
          fallback_level: 0,
          fallback_reasons: [],
          timed_out: false,
          duration_ms: 0,
          error: input.use_scout === false ? 'skipped by use_scout=false' : 'review_scout disabled',
        };
      }
      multimodalUnreviewed = !l4Ok;

      const primaryPrompt = buildReviewPrompt({
        workspaceDir,
        mode,
        content,
        targetPaths,
        focusAreas,
        strictness,
        diffText,
        scoutEvidence: multimodalEvidence,
        multimodalNote: multimodalUnreviewed ? unreviewedPromptNote : '',
      });

      const primaryTextTier = tiers[0] || cfg.critic;
      const criticFallbacks = tiers.slice(1);
      seq = await runTierSequence({
        tiers: [primaryTextTier],
        prompt: primaryPrompt,
        mode: 'review',
        workspaceDir,
        server,
        cfg,
        conversationKey,
        taskId: task.id,
        files: [],
        preferPaid,
        deadlineAt,
        signal,
        idleTimeoutSec,
        onProgress,
      });

      if (!seq.ok && criticFallbacks.length > 0) {
        const primarySeq = seq;
        const primaryFailureReasons =
          Array.isArray(primarySeq.fallbackReasons) && primarySeq.fallbackReasons.length > 0
            ? [...primarySeq.fallbackReasons]
            : [`glm_text_primary_failed: ${buildFailureSummary(primarySeq.failure, primarySeq.fallbackReasons)}`];
        const fallbackPrompt = buildReviewPrompt({
          workspaceDir,
          mode,
          content,
          targetPaths,
          focusAreas,
          strictness,
          diffText,
          scoutEvidence: multimodalEvidence,
          attachmentFiles: existingAssetFiles,
          multimodalNote: '',
        });
        const fallbackSeq = await runTierSequence({
          tiers: criticFallbacks,
          prompt: fallbackPrompt,
          mode: 'review',
          workspaceDir,
          server,
          cfg,
          conversationKey,
          taskId: task.id,
          files: existingAssetFiles,
          levelOffset: 1,
          preferPaid,
          deadlineAt,
          signal,
          idleTimeoutSec,
          onProgress,
        });
        seq = {
          ...fallbackSeq,
          attempts: [...primarySeq.attempts, ...fallbackSeq.attempts],
          fallbackReasons: [
            ...primaryFailureReasons,
            ...(Array.isArray(fallbackSeq.fallbackReasons) ? fallbackSeq.fallbackReasons : []),
          ],
        };
        if (fallbackSeq.ok) {
          const noAssetsRequested = classification.allAssets.length === 0;
          if (unresolvedFiles.length === 0 && (existingAssetFiles.length > 0 || noAssetsRequested)) {
            multimodalUnreviewed = false;
          }
        }
      }
    } else {
      if (shouldUseScout) {
        const run = await runScout({ multimodalAssist: false, files: [] });
        if (run.ok) scoutEvidence = run.text;
        scoutMeta = run.meta;
      }

      prompt = buildReviewPrompt({
        workspaceDir,
        mode,
        content,
        targetPaths,
        focusAreas,
        strictness,
        diffText,
        scoutEvidence,
      });

      seq = await runTierSequence({
        tiers,
        prompt,
        mode: 'review',
        workspaceDir,
        server,
        cfg,
        conversationKey,
        taskId: task.id,
        preferPaid,
        deadlineAt,
        signal,
        idleTimeoutSec,
        onProgress,
      });
    }
    const combinedAttempts = [...scoutAttempts, ...seq.attempts];
    const durationMs = Math.max(0, nowFn() - startedAt);
    const cancelled = Boolean(seq.cancelled);
    const deadlineExceeded = Boolean(seq.deadlineExceeded);
    const status = seq.ok ? 'ok' : cancelled ? 'cancelled' : 'failed';
    const modelUsed = seq.ok ? seq.spec : (seq.failure?.spec ?? null);
    const fallbackLevel = seq.ok ? seq.level : (seq.failure?.level ?? 0);
    const rawText = seq.ok
      ? seq.parsed.text.trim()
      : cancelled
        ? 'Cancelled'
        : deadlineExceeded
          ? 'Sync deadline exceeded'
          : buildFailureSummary(seq.failure, seq.fallbackReasons);
    const parsedReview = seq.ok
      ? parseReviewJson(rawText)
      : {
          parsed: false,
          verdict: 'BLOCK',
          blocking_issues: [],
          blind_spots: [],
          alternative_approach: null,
          summary: rawText,
        };

    if (unresolvedFiles.length > 0) multimodalUnreviewed = true;
    const unresolvedBlindSpot =
      unresolvedFiles.length > 0
        ? `多模态附件未找到或无法读取（${unresolvedFiles.join(', ')}），相关多模态内容未评审`
        : '';
    if (multimodalUnreviewed) {
      if (!Array.isArray(parsedReview.blind_spots)) parsedReview.blind_spots = [];
      if (unresolvedBlindSpot && !parsedReview.blind_spots.includes(unresolvedBlindSpot)) {
        parsedReview.blind_spots.push(unresolvedBlindSpot);
      }
      if (!parsedReview.blind_spots.includes(unreviewedReason)) {
        parsedReview.blind_spots.push(unreviewedReason);
      }
      if (!String(parsedReview.summary || '').includes(unreviewedTag)) {
        parsedReview.summary = `${unreviewedTag} ${parsedReview.summary || ''}`.trim();
      }
    }

    const lastAttempt = [...seq.attempts].reverse().find((a) => !a.skipped);
    const extraParts = [];
    if (scoutMeta) {
      const loggedEvidence = multimodalEvidence || scoutEvidence;
      extraParts.push(`## L4 Review Scout\n${JSON.stringify(scoutMeta, null, 2)}${loggedEvidence ? `\n\n### L4 Evidence Pack\n${loggedEvidence}` : ''}`);
    }
    if (diffText) {
      extraParts.push(`## captured git diff\n${diffText}`);
    }
    const logPath = writeFullLog(cfg.log_dir, 'route_review', {
      duration_ms: durationMs,
      metadata: {
        task_id: task.id,
        parent_task_id: parentTaskId,
        workspace_dir: workspaceDir,
        mode,
        strictness,
        diff_ref: diffRef || null,
        target_paths: targetPaths,
        focus_areas: focusAreas,
        attachments: classification.allAssets,
        existing_asset_files: existingAssetFiles,
        review_route: classification.route,
        multimodal_unreviewed: multimodalUnreviewed,
        multimodal_classification: classification,
        server: sanitizeServerInfo(server),
        estimated_prompt_tokens: seq.estimatedTokens,
        status,
        verdict: parsedReview.verdict,
        parsed_json: parsedReview.parsed,
        model_used: modelUsed,
        fallback_level: fallbackLevel,
        fallback_reasons: seq.fallbackReasons,
        scout: scoutMeta,
        scout_runs: scoutRuns,
        multimodal_assist_scout: multimodalScoutMeta,
      },
      request: prompt,
      attempts: combinedAttempts,
      extra: extraParts.length > 0 ? extraParts.join('\n\n') : undefined,
      stdout: lastAttempt?.stdout,
      stderr: lastAttempt?.stderr,
    });

    const summary = truncateOutput(parsedReview.summary, cfg.max_output_chars, logPath);
    const timedOut = Boolean(!seq.ok && (seq.failure?.result?.timedOut || deadlineExceeded));
    const finalSessionId =
      (seq.ok ? seq.parsed?.sessionID : seq.failure?.parsed?.sessionID) ||
      seq.progress?.session_id ||
      null;
    const progress = seq.timeoutCheck?.progress ?? seq.progress ?? null;
    const errorText =
      status === 'ok'
        ? null
        : cancelled
          ? 'Cancelled'
          : deadlineExceeded
            ? 'Sync deadline exceeded'
            : summary;

    stateStore.finishTask(task.id, {
      status,
      verdict: parsedReview.verdict,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      summary,
      session_id: finalSessionId,
      modified_files: [],
      progress,
      error: errorText,
      tool: 'route_review',
      async: Boolean(callOptions?.asyncTask),
      log_path: logPath,
      duration_ms: durationMs,
      timed_out: timedOut,
      review: {
        verdict: parsedReview.verdict,
        blocking_issues: parsedReview.blocking_issues,
        blind_spots: parsedReview.blind_spots,
        alternative_approach: parsedReview.alternative_approach,
        review_route: classification.route,
        multimodal_unreviewed: multimodalUnreviewed,
      },
    });

    lastCall = {
      tool: 'route_review',
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      duration_ms: durationMs,
      log_path: logPath,
      timestamp: timestamp(),
    };

    const output = {
      status,
      verdict: parsedReview.verdict,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      blocking_issues: parsedReview.blocking_issues,
      blind_spots: parsedReview.blind_spots,
      alternative_approach: parsedReview.alternative_approach,
      summary,
      parsed_json: parsedReview.parsed,
      review_route: classification.route,
      multimodal_unreviewed: multimodalUnreviewed,
      log_path: logPath,
      raw_log_path: logPath,
      session_id: finalSessionId,
      progress,
      duration_ms: durationMs,
      concurrency_mode: dispatch.mode,
      active_concurrency: dispatch.active,
    };
    if (cancelled) {
      output.cancelled = true;
      output.aborted = true;
      output.error = errorText;
    }
    if (deadlineExceeded) {
      output.deadline_exceeded = true;
      output.deadlineExceeded = true;
      output.error = errorText;
    }
    if (scoutMeta) {
      output.scout = { ...scoutMeta, concurrency_mode: dispatch.mode, active_concurrency: dispatch.active };
    }
    return output;
    } finally {
      dispatch.release();
    }
  }

  // -------------------------------------------------------------------------
  // Tool 5: route_swarm (Parallel Sharded Fan-out / Fan-in)
  // -------------------------------------------------------------------------
  async function routeSwarm(input = {}, callOptions = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
    const conversationKey = resolveConversationKey(input, { defaultConversationId });
    const workspaceDir = resolveWorkspace(input.workspace_dir);
    const mode = typeof input.mode === 'string' ? input.mode.trim() : '';
    const sharedSop = String(input.shared_sop ?? '').trim();
    const rawTasks = Array.isArray(input.tasks) ? input.tasks : [];
    const batchId = callOptions?.taskId || generateTaskId('swarm');

    const profileName =
      typeof input.profile === 'string' && input.profile.trim()
        ? input.profile.trim()
        : cfg.swarm?.default_profile || 'coder';
    const isolateWorktree = mode === 'write' && Boolean(input.isolate_worktree);
    const failFast = Boolean(input.fail_fast);

    if (mode !== 'readonly' && mode !== 'write') {
      return {
        batch_id: batchId,
        status: 'error',
        error: 'mode must be "readonly" or "write"',
        mode,
        profile: profileName,
        total: rawTasks.length,
        succeeded: 0,
        failed: rawTasks.length,
        duration_ms: 0,
        results: [],
      };
    }
    if (!sharedSop) {
      return {
        batch_id: batchId,
        status: 'error',
        error: 'shared_sop is required',
        mode,
        profile: profileName,
        total: rawTasks.length,
        succeeded: 0,
        failed: rawTasks.length,
        duration_ms: 0,
        results: [],
      };
    }
    if (rawTasks.length === 0) {
      return {
        batch_id: batchId,
        status: 'error',
        error: 'tasks must be a non-empty array',
        mode,
        profile: profileName,
        total: 0,
        succeeded: 0,
        failed: 0,
        duration_ms: 0,
        results: [],
      };
    }

    const normalizedTasks = rawTasks.map((t, idx) => ({
      id: String(t?.id || `shard-${idx + 1}`).trim() || `shard-${idx + 1}`,
      target: String(t?.target ?? '').trim(),
      extra_spec: t?.extra_spec ? String(t.extra_spec) : '',
      allowed_files: normalizeStringList(t?.allowed_files),
      verify_command: typeof t?.verify_command === 'string' ? t.verify_command.trim() : '',
    }));

    for (const st of normalizedTasks) {
      if (!st.target) {
        return {
          batch_id: batchId,
          status: 'error',
          error: `Swarm task "${st.id}" is missing a non-empty target`,
          mode,
          profile: profileName,
          total: normalizedTasks.length,
          succeeded: 0,
          failed: normalizedTasks.length,
          duration_ms: 0,
          results: [],
        };
      }
    }

    if (mode === 'write' && !isolateWorktree) {
      const check = validateDisjointAllowedFiles(normalizedTasks, workspaceDir);
      if (!check.ok) {
        return {
          batch_id: batchId,
          status: 'error',
          error: check.error,
          mode,
          profile: profileName,
          total: normalizedTasks.length,
          succeeded: 0,
          failed: normalizedTasks.length,
          duration_ms: 0,
          results: [],
        };
      }
    }

    const maxAllowedConcurrency = Math.min(
      cfg.concurrency?.max_parallel_tasks || DEFAULT_CONCURRENCY.max_parallel_tasks,
      cfg.swarm?.max_concurrency || DEFAULT_SWARM.max_concurrency,
    );
    const requestedConc = Number(input.max_concurrency);
    const effectiveConcurrency = Math.max(
      1,
      Math.min(
        Number.isFinite(requestedConc) && requestedConc > 0 ? Math.floor(requestedConc) : maxAllowedConcurrency,
        maxAllowedConcurrency,
        normalizedTasks.length,
      ),
    );
    const tiers = tierList(cfg, 'swarm', profileName, null, Math.max(1, effectiveConcurrency));
    const primaryTier = tiers[0] || DEFAULT_SWARM.profiles.coder;
    const inheritedBlackboardId =
      typeof input.blackboard_id === 'string' && input.blackboard_id.trim()
        ? input.blackboard_id.trim()
        : null;
    const blackboardEnabled =
      Boolean(inheritedBlackboardId) ||
      (input.blackboard_enabled !== false && cfg.blackboard?.enabled !== false);

    if (input.async === true) {
      return startBackgroundTask({
        tool: 'route_swarm',
        input,
        callOptions,
        startInfo: (_taskId, startedAtIso) => ({
          tool: 'route_swarm',
          input: { mode, shared_sop: sharedSop, tasks: normalizedTasks },
          workspace_dir: workspaceDir,
          initial_tier: 'Swarm',
          initial_model: formatModelSpec(primaryTier.model, primaryTier.variant),
          batch_id: _taskId,
          swarm_mode: mode,
          swarm_profile: profileName,
          total_shards: normalizedTasks.length,
          ...taskLinkage(input, callOptions),
          log_dir: cfg.log_dir,
          started_at: startedAtIso,
        }),
        run: (innerInput, innerCallOptions) => routeSwarm(innerInput, innerCallOptions),
      });
    }

    const autoBackgroundResult = await maybeAutoBackground({
      tool: 'route_swarm',
      input,
      callOptions,
      cfg,
      startInfo: (_taskId, startedAtIso) => ({
        tool: 'route_swarm',
        input: { mode, shared_sop: sharedSop, tasks: normalizedTasks },
        workspace_dir: workspaceDir,
        initial_tier: 'Swarm',
        initial_model: formatModelSpec(primaryTier.model, primaryTier.variant),
        batch_id: _taskId,
        swarm_mode: mode,
        swarm_profile: profileName,
        total_shards: normalizedTasks.length,
        ...taskLinkage(input, callOptions),
        log_dir: cfg.log_dir,
        started_at: startedAtIso,
      }),
      run: (innerInput, innerCallOptions) => routeSwarm(innerInput, innerCallOptions),
    });
    if (autoBackgroundResult) return autoBackgroundResult;

    const signal = callOptions?.signal || input.signal || null;
    const deadlineAt = computeDeadlineAt(input, callOptions, cfg);
    const preferPaid =
      input.prefer_paid === true ? true : input.prefer_paid === false ? false : Boolean(cfg.prefer_paid);
    const idleTimeoutSec = resolveIdleTimeoutSec(input, callOptions, cfg);
    const onProgress = typeof callOptions?.onProgress === 'function' ? callOptions.onProgress : null;
    const rawQueueTimeout =
      input.queue_timeout_sec !== undefined && input.queue_timeout_sec !== null && input.queue_timeout_sec !== ''
        ? Number(input.queue_timeout_sec)
        : cfg.concurrency?.write_queue_timeout_sec ?? DEFAULT_CONCURRENCY.write_queue_timeout_sec;
    const queueTimeoutMs =
      (Number.isFinite(rawQueueTimeout) && rawQueueTimeout >= 0 ? rawQueueTimeout : 15) * 1000;

    // Scoped blackboard lifecycle: validation already passed above; create or
    // inherit the scope only now, and always archive owned scopes in finally.
    let scopeId = null;
    let ownsBlackboard = false;
    let initialBlackboardSummary = null;
    const blackboardWarnings = [];
    if (blackboardEnabled) {
      if (inheritedBlackboardId) {
        scopeId = inheritedBlackboardId;
        ownsBlackboard = false;
      } else {
        scopeId = generateScopeId('bb', batchId);
        ownsBlackboard = true;
        try {
          const createdScope = await blackboardStore.createScope({
            scope_id: scopeId,
            parent_task_id: batchId,
            scope_kind: 'swarm',
            title: String(input.title ?? '').trim() || `Swarm ${mode} (${profileName})`,
            workspace_dir: workspaceDir,
            initial_entries: Array.isArray(input.initial_blackboard) ? input.initial_blackboard : [],
          });
          if (createdScope) initialBlackboardSummary = summarizeBlackboard(createdScope);
        } catch (err) {
          blackboardWarnings.push({
            code: 'BLACKBOARD_CREATE_FAILED',
            message: err?.message || String(err),
            scope_id: scopeId,
          });
          if (ownsBlackboard) {
            scopeId = null;
            ownsBlackboard = false;
          }
        }
      }
      if (scopeId && !initialBlackboardSummary) {
        try {
          const existingScope = await blackboardStore.getScope(scopeId);
          if (existingScope) initialBlackboardSummary = summarizeBlackboard(existingScope);
        } catch {
          /* non-fatal */
        }
      }
    }

    const batchTask = stateStore.startTask({
      id: batchId,
      tool: 'route_swarm',
      input: { mode, shared_sop: sharedSop, tasks: normalizedTasks },
      workspace_dir: workspaceDir,
      initial_tier: 'Swarm',
      initial_model: formatModelSpec(primaryTier.model, primaryTier.variant),
      batch_id: batchId,
      swarm_mode: mode,
      swarm_profile: profileName,
      total_shards: normalizedTasks.length,
      ...taskLinkage(input, callOptions),
      blackboard_id: scopeId || null,
      blackboard_summary: initialBlackboardSummary,
      log_dir: cfg.log_dir,
      async: Boolean(callOptions?.asyncTask),
    });

    const appendSwarmBlackboardEntries = async (shard, entries, opts = {}) => {
      if (!scopeId || !Array.isArray(entries) || entries.length === 0) return;
      try {
        const res = await blackboardStore.appendEntries(scopeId, entries, {
          allowOrchestrator: opts.allowOrchestrator === true,
        });
        if (res && Array.isArray(res.rejected) && res.rejected.length > 0) {
          blackboardWarnings.push({
            shard_id: shard?.id ?? null,
            code: 'BLACKBOARD_ENTRY_REJECTED',
            reasons: res.rejected.map((r) => r.rejected_reason),
          });
        }
      } catch (err) {
        blackboardWarnings.push({
          shard_id: shard?.id ?? null,
          code: err?.code || 'BLACKBOARD_APPEND_FAILED',
          message: err?.message || String(err),
        });
      }
    };

    const appendShardBlocker = async (shard, status, detail, opts = {}) => {
      if (!scopeId || status === 'ok') return;
      const isConflict = opts.fatal === true || status === 'conflict';
      const cleanDetail = detail
        ? String(detail).replace(/\s+/g, ' ').trim().slice(0, 240)
        : '';
      const entry = {
        type: 'blocker',
        severity: isConflict ? 'fatal' : 'warning',
        title: isConflict
          ? `Shard ${shard.id} merge conflict`
          : `Shard ${shard.id} ${status}`,
        content: isConflict
          ? `Worktree merge conflict for shard "${shard.id}"${cleanDetail ? `: ${cleanDetail}` : ''}`
          : `Shard "${shard.id}" finished with status "${status}"${cleanDetail ? `: ${cleanDetail}` : ''}`,
        author: 'shard:' + shard.id,
        shard_id: shard.id,
        stage_id: input.stage_id || null,
        authority: 'worker',
      };
      await appendSwarmBlackboardEntries(shard, [entry], { allowOrchestrator: false });
    };

    const shardOutputs = new Array(normalizedTasks.length);
    const worktreePatches = new Array(normalizedTasks.length);
    let aborted = false;
    let nextIndex = 0;

    try {
    const server = await detectServerNow(cfg);
    const perShardSummaryMax = Math.max(
      240,
      Math.min(600, Math.floor(cfg.max_output_chars / Math.max(1, Math.min(normalizedTasks.length, 4)))),
    );

    async function runOneShard(idx) {
      const shard = normalizedTasks[idx];
      if (aborted && failFast) {
        shardOutputs[idx] = {
          id: shard.id,
          status: 'skipped',
          model_used: null,
          fallback_level: 0,
          modified_files: [],
          verify_exit_code: null,
          summary: 'Skipped due to fail_fast after an earlier shard failure.',
          log_path: null,
          duration_ms: 0,
        };
        return;
      }

      const shardDispatch = beginDispatch(Math.max(1, effectiveConcurrency));
      const shardStartedAt = nowFn();
      const shardTask = stateStore.startTask({
        tool: 'route_swarm_shard',
        input: { shard_id: shard.id, target: shard.target },
        workspace_dir: workspaceDir,
        initial_tier: 'Swarm',
        initial_model: formatModelSpec(primaryTier.model, primaryTier.variant),
        allowed_files: shard.allowed_files,
        verify_command: shard.verify_command || null,
        batch_id: batchId,
        shard_id: shard.id,
        parent_task_id: batchTask.id,
        swarm_mode: mode,
        swarm_profile: profileName,
        ...(typeof input.workflow_id === 'string' && input.workflow_id.trim()
          ? { workflow_id: input.workflow_id.trim() }
          : {}),
        ...(typeof input.stage_id === 'string' && input.stage_id.trim()
          ? { stage_id: input.stage_id.trim() }
          : {}),
        blackboard_id: scopeId || null,
        log_dir: cfg.log_dir,
        async: Boolean(callOptions?.asyncTask),
      });

      const safeShardId = shard.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || `shard_${idx}`;
      let execDir = workspaceDir;
      let worktreeDir = null;
      let patchContent = '';

      const executeBody = async () => {
        if (isolateWorktree) {
          const wtName = `opencode-wt-${batchId}-${safeShardId}-${crypto.randomBytes(3).toString('hex')}`;
          worktreeDir = path.join(os.tmpdir(), wtName);
          const addRes = await execCommandImpl(`git worktree add --detach "${worktreeDir}" HEAD`, {
            cwd: workspaceDir,
            timeoutSec: 30,
            env: {},
          });
          if (addRes.exitCode !== 0) {
            throw new Error(`Failed to create git worktree for shard "${shard.id}": ${addRes.stderr || addRes.stdout}`);
          }
          execDir = worktreeDir;
        }

        let blackboardSection = '';
        if (scopeId) {
          try {
            const freshScope = await blackboardStore.getScope(scopeId);
            if (freshScope) {
              blackboardSection = buildBlackboardPromptSection(freshScope, {
                maxChars: cfg.blackboard?.max_prompt_chars ?? DEFAULT_BLACKBOARD.max_prompt_chars,
                maxEntries: cfg.blackboard?.max_prompt_entries ?? DEFAULT_BLACKBOARD.max_prompt_entries,
                shardId: shard.id,
              });
            }
          } catch {
            /* non-fatal */
          }
        }
        const prompt = buildSwarmShardPrompt({
          workspaceDir: execDir,
          mode,
          sharedSop,
          shard,
          blackboardSection,
        });
        const runMode = mode === 'write' ? 'swarm_write' : 'swarm_readonly';
        const enableCoderProgressCheck = mode === 'write' && profileName === 'coder';
        const progressCheckTimeoutSec = clampPositiveInt(
          cfg.coder.progress_check_timeout_sec,
          DEFAULT_CODER.progress_check_timeout_sec,
        );
        const seq = await runTierSequence({
          tiers,
          prompt,
          mode: runMode,
          workspaceDir: execDir,
          server,
          cfg,
          conversationKey,
          taskId: shardTask.id,
          progressCheckOnTimeout: enableCoderProgressCheck,
          progressCheckTimeoutSec,
          preferPaid,
          deadlineAt,
          signal,
          idleTimeoutSec,
          onProgress,
        });

        let status = seq.ok
          ? 'ok'
          : seq.cancelled
            ? 'cancelled'
            : seq.stoppedOnTimeout
              ? 'timed_out'
              : 'failed';
        let modifiedFiles = [];
        let gitDiffStat = '';
        let verifyExitCode = null;
        let verifyErrors = '';

        if (mode === 'write' && !seq.cancelled && !seq.deadlineExceeded) {
          const gs = await execCommandImpl('git status --short', {
            cwd: execDir,
            timeoutSec: 15,
            env: {},
          });
          if (gs.exitCode === 0) {
            modifiedFiles = parseGitStatusShort(gs.stdout);
          }
          const gd = await execCommandImpl('git diff --stat', {
            cwd: execDir,
            timeoutSec: 15,
            env: {},
          });
          if (gd.exitCode === 0) {
            gitDiffStat = String(gd.stdout || '').trim();
          }

          if (shard.verify_command && !seq.stoppedOnTimeout) {
            const vTimeout = clampPositiveInt(cfg.verify?.timeout_sec, DEFAULT_VERIFY.timeout_sec);
            const vres = await execCommandImpl(shard.verify_command, {
              cwd: execDir,
              timeoutSec: vTimeout,
              env: {},
            });
            verifyExitCode = vres.timedOut ? 124 : vres.exitCode;
            if (verifyExitCode !== 0) {
              if (seq.ok) status = 'verify_failed';
              verifyErrors = extractVerifyErrors(vres.stdout || '', vres.stderr || '', 500);
            }
          }

          if (isolateWorktree) {
            // Stage untracked files as intent-to-add so `git diff HEAD` captures new files in the patch.
            await execCommandImpl('git add -N .', { cwd: execDir, timeoutSec: 15, env: {} });
            const patchRes = await execCommandImpl('git diff HEAD', {
              cwd: execDir,
              timeoutSec: 20,
              env: {},
            });
            if (patchRes.exitCode === 0 && patchRes.stdout) {
              patchContent = patchRes.stdout;
            }
          }
        }

        const shardDurationMs = Math.max(0, nowFn() - shardStartedAt);
        const modelUsed = seq.ok ? seq.spec : (seq.failure?.spec ?? null);
        const fallbackLevel = seq.ok ? seq.level : (seq.failure?.level ?? 0);
        let rawSummary;
        if (seq.ok) {
          rawSummary = seq.parsed.text.trim();
        } else if (seq.stoppedOnTimeout) {
          const check = seq.timeoutCheck || {};
          const sid = check.session_id || null;
          rawSummary = check.ok && check.report
            ? `Shard timed out after ${seq.timeoutSec}s${sid ? ` (session_id: ${sid})` : ''}. Progress: ${check.report}`
            : `Shard timed out after ${seq.timeoutSec}s and progress check failed: ${check.error || 'unavailable'}.`;
        } else if (seq.cancelled) {
          rawSummary = 'Cancelled';
        } else if (seq.deadlineExceeded) {
          rawSummary = 'Sync deadline exceeded';
        } else {
          rawSummary = buildFailureSummary(seq.failure, seq.fallbackReasons);
        }
        let cleanedRawSummary = rawSummary;
        if (scopeId) {
          const extracted = extractBlackboardEntriesFromText(rawSummary);
          if (extracted && typeof extracted.cleanedText === 'string') {
            cleanedRawSummary = extracted.cleanedText;
          }
          if (extracted && Array.isArray(extracted.entries) && extracted.entries.length > 0) {
            await appendSwarmBlackboardEntries(
              shard,
              extracted.entries.map((e) => ({
                ...e,
                author: 'shard:' + shard.id,
                shard_id: shard.id,
                stage_id: input.stage_id || null,
              })),
              { allowOrchestrator: false },
            );
          }
        }
        const lastAttempt = [...seq.attempts].reverse().find((a) => !a.skipped);

        const logPath = writeFullLog(cfg.log_dir, `route_swarm_${safeShardId}`, {
          duration_ms: shardDurationMs,
          metadata: {
            batch_id: batchId,
            task_id: shardTask.id,
            shard_id: shard.id,
            mode,
            profile: profileName,
            isolate_worktree: isolateWorktree,
            workspace_dir: workspaceDir,
            exec_dir: execDir,
            target: shard.target,
            allowed_files: shard.allowed_files,
            verify_command: shard.verify_command || null,
            status,
            timed_out: Boolean(!seq.ok && seq.failure?.result?.timedOut),
            progress_check: seq.timeoutCheck || null,
            model_used: modelUsed,
            fallback_level: fallbackLevel,
            fallback_reasons: seq.fallbackReasons,
            modified_files: modifiedFiles,
            verify_exit_code: verifyExitCode,
          },
          request: prompt,
          attempts: seq.attempts,
          extra: [
            seq.stoppedOnTimeout && seq.timeoutCheck ? `## timeout progress_check\n${JSON.stringify(seq.timeoutCheck, null, 2)}` : '',
            gitDiffStat ? `## git diff --stat\n${gitDiffStat}` : '',
            verifyErrors ? `## verify_errors\n${verifyErrors}` : '',
          ]
            .filter(Boolean)
            .join('\n\n') || undefined,
          stdout: lastAttempt?.stdout,
          stderr: lastAttempt?.stderr,
        });

        const summary = truncateOutput(cleanedRawSummary, perShardSummaryMax, logPath);
        const shardSessionId =
          (seq.ok ? seq.parsed?.sessionID : seq.failure?.parsed?.sessionID) ||
          seq.progress?.session_id ||
          seq.timeoutCheck?.session_id ||
          null;
        const shardProgress = seq.timeoutCheck?.progress ?? seq.progress ?? null;
        const shardTimedOut = Boolean(!seq.ok && (seq.failure?.result?.timedOut || seq.deadlineExceeded));
        const shardError =
          status === 'ok'
            ? null
            : seq.cancelled
              ? 'Cancelled'
              : seq.deadlineExceeded
                ? 'Sync deadline exceeded'
                : summary;
        stateStore.finishTask(shardTask.id, {
          status,
          model_used: modelUsed,
          fallback_level: fallbackLevel,
          fallback_reasons: seq.fallbackReasons,
          modified_files: modifiedFiles,
          git_diff_stat: gitDiffStat,
          verify_exit_code: verifyExitCode,
          verify_errors: verifyErrors,
          summary,
          session_id: shardSessionId,
          progress: shardProgress,
          error: shardError,
          tool: 'route_swarm_shard',
          async: Boolean(callOptions?.asyncTask),
          log_path: logPath,
          duration_ms: shardDurationMs,
          timed_out: shardTimedOut,
        });

        if (status !== 'ok') {
          await appendShardBlocker(shard, status, summary);
        }
        if (status !== 'ok' && failFast) {
          aborted = true;
        }

        worktreePatches[idx] = {
          patch: patchContent,
          safeShardId,
          shardTaskId: shardTask.id,
        };
        const shardOutput = {
          id: shard.id,
          status,
          model_used: modelUsed,
          fallback_level: fallbackLevel,
          modified_files: modifiedFiles,
          verify_exit_code: verifyExitCode,
          summary,
          log_path: logPath,
          duration_ms: shardDurationMs,
          session_id: shardSessionId,
          progress: shardProgress,
        };
        if (seq.stoppedOnTimeout) {
          shardOutput.timed_out = true;
          shardOutput.session_id = seq.timeoutCheck?.session_id ?? shardSessionId;
          shardOutput.progress_check = seq.timeoutCheck;
        }
        if (seq.cancelled) {
          shardOutput.cancelled = true;
          shardOutput.aborted = true;
          shardOutput.error = shardError;
        }
        if (seq.deadlineExceeded) {
          shardOutput.deadline_exceeded = true;
          shardOutput.error = shardError;
        }
        shardOutputs[idx] = shardOutput;
      };

      try {
        if (mode === 'write' && !isolateWorktree) {
          await writeSemaphore.run(executeBody, {
            timeoutMs: queueTimeoutMs,
            signal,
            taskId: shardTask.id,
            label: `route_swarm:${shard.id}`,
          });
        } else {
          await executeBody();
        }
      } catch (err) {
        const shardDurationMs = Math.max(0, nowFn() - shardStartedAt);
        const errMsg = err?.message || String(err);
        const isBusy = err?.code === 'SEMAPHORE_BUSY';
        const isAbort = err?.code === 'ABORT_ERR';
        const lockStatus = isBusy ? 'busy' : isAbort ? 'cancelled' : 'failed';
        const lockOutput = {
          id: shard.id,
          status: lockStatus,
          model_used: null,
          fallback_level: 0,
          modified_files: [],
          verify_exit_code: null,
          summary: errMsg,
          error: errMsg,
          log_path: null,
          duration_ms: shardDurationMs,
        };
        if (isBusy) {
          lockOutput.task_id = shardTask.id;
          lockOutput.busy_holders = (Array.isArray(err.holders) ? err.holders : [])
            .map((h) => h.taskId)
            .filter(Boolean);
          lockOutput.active_writes = err.active;
          lockOutput.max_parallel_writes = err.limit;
          lockOutput.queued_ms = err.waitedMs;
        } else if (isAbort) {
          lockOutput.aborted = true;
          lockOutput.task_id = shardTask.id;
        }
        stateStore.finishTask(shardTask.id, {
          status: lockStatus,
          summary: errMsg,
          error: errMsg,
          session_id: null,
          modified_files: [],
          progress: null,
          tool: 'route_swarm_shard',
          async: Boolean(callOptions?.asyncTask),
          duration_ms: shardDurationMs,
        });
        if (lockStatus !== 'ok') {
          await appendShardBlocker(shard, lockStatus, errMsg);
        }
        if (failFast) aborted = true;
        shardOutputs[idx] = lockOutput;
      } finally {
        if (worktreeDir) {
          try {
            await execCommandImpl(`git worktree remove --force "${worktreeDir}"`, {
              cwd: workspaceDir,
              timeoutSec: 20,
              env: {},
            });
          } catch {
            // ignore
          }
          try {
            fs.rmSync(worktreeDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        }
        shardDispatch.release();
      }
    }

    // Bounded concurrent worker pool
    const workers = Array.from({ length: effectiveConcurrency }, async () => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= normalizedTasks.length) break;
        await runOneShard(idx);
      }
    });
    await Promise.all(workers);

    // Worktree post-processing: auto-merge conflict-free succeeded shards; preserve conflicted/failed patches
    if (isolateWorktree) {
      fs.mkdirSync(cfg.log_dir, { recursive: true });
      for (let idx = 0; idx < normalizedTasks.length; idx++) {
        const out = shardOutputs[idx];
        const info = worktreePatches[idx];
        if (!out || !info) continue;
        const patch = info.patch || '';
        if (!patch.trim()) {
          if (out.status === 'ok') {
            out.merge_status = 'no_changes';
          }
          continue;
        }

        if (out.status === 'ok') {
          const tmpPatch = path.join(os.tmpdir(), `opencode-patch-${batchId}-${info.safeShardId}.patch`);
          try {
            fs.writeFileSync(tmpPatch, patch, 'utf8');
            const checkRes = await execCommandImpl(`git apply --check "${tmpPatch}"`, {
              cwd: workspaceDir,
              timeoutSec: 20,
              env: {},
            });
            if (checkRes.exitCode === 0) {
              const applyRes = await execCommandImpl(`git apply "${tmpPatch}"`, {
                cwd: workspaceDir,
                timeoutSec: 20,
                env: {},
              });
              if (applyRes.exitCode === 0) {
                out.merge_status = 'applied';
              } else {
                const savedPatch = path.resolve(cfg.log_dir, `${batchId}-${info.safeShardId}-conflict.patch`);
                fs.writeFileSync(savedPatch, patch, 'utf8');
                out.merge_status = 'conflict';
                out.patch_path = savedPatch;
                out.status = 'conflict';
                stateStore.finishTask(info.shardTaskId, {
                  status: 'failed',
                  merge_status: 'conflict',
                  patch_path: savedPatch,
                  summary: `${out.summary}\n[worktree merge conflict; patch saved: ${savedPatch}]`,
                  duration_ms: out.duration_ms,
                });
                await appendShardBlocker(normalizedTasks[idx], 'conflict', `patch saved: ${savedPatch}`, {
                  fatal: true,
                });
              }
            } else {
              const savedPatch = path.resolve(cfg.log_dir, `${batchId}-${info.safeShardId}-conflict.patch`);
              fs.writeFileSync(savedPatch, patch, 'utf8');
              out.merge_status = 'conflict';
              out.patch_path = savedPatch;
              out.status = 'conflict';
              stateStore.finishTask(info.shardTaskId, {
                status: 'failed',
                merge_status: 'conflict',
                patch_path: savedPatch,
                summary: `${out.summary}\n[worktree merge conflict; patch saved: ${savedPatch}]`,
                duration_ms: out.duration_ms,
              });
              await appendShardBlocker(normalizedTasks[idx], 'conflict', `patch saved: ${savedPatch}`, {
                fatal: true,
              });
            }
          } finally {
            try {
              fs.rmSync(tmpPatch, { force: true });
            } catch {
              // ignore
            }
          }
        } else {
          const savedPatch = path.resolve(cfg.log_dir, `${batchId}-${info.safeShardId}-failed.patch`);
          fs.writeFileSync(savedPatch, patch, 'utf8');
          out.merge_status = 'preserved';
          out.patch_path = savedPatch;
          stateStore.finishTask(info.shardTaskId, {
            status: out.status,
            merge_status: 'preserved',
            patch_path: savedPatch,
            summary: out.summary,
            duration_ms: out.duration_ms,
          });
        }
      }
    }
    } finally {
      if (ownsBlackboard && scopeId) {
        try {
          await blackboardStore.archiveScope(scopeId);
        } catch {
          /* non-fatal */
        }
      }
    }

    let finalScope = null;
    if (scopeId) {
      try {
        finalScope = await blackboardStore.getScope(scopeId);
      } catch {
        finalScope = null;
      }
    }
    const finalBlackboardSummary = finalScope ? summarizeBlackboard(finalScope) : null;

    const succeeded = shardOutputs.filter((r) => r && r.status === 'ok').length;
    const failed = normalizedTasks.length - succeeded;
    const batchStatus = succeeded === normalizedTasks.length ? 'ok' : succeeded > 0 ? 'partial' : 'error';
    const durationMs = Math.max(0, nowFn() - startedAt);

    const batchLogPath = writeFullLog(cfg.log_dir, 'route_swarm', {
      duration_ms: durationMs,
      metadata: {
        batch_id: batchId,
        mode,
        profile: profileName,
        isolate_worktree: isolateWorktree,
        fail_fast: failFast,
        max_concurrency: effectiveConcurrency,
        workspace_dir: workspaceDir,
        status: batchStatus,
        total: normalizedTasks.length,
        succeeded,
        failed,
      },
      extra: JSON.stringify(shardOutputs, null, 2),
    });

    const batchSummary = `Swarm ${mode} (${profileName}): ${succeeded}/${normalizedTasks.length} succeeded, ${failed} failed in ${formatDuration(durationMs)}.`;
    const batchModifiedFiles = [
      ...new Set(shardOutputs.flatMap((r) => (r && Array.isArray(r.modified_files) ? r.modified_files : []))),
    ];
    const batchSessionId = shardOutputs.map((r) => r?.session_id).find(Boolean) || null;
    const batchProgress = {
      succeeded,
      failed,
      total: normalizedTasks.length,
    };
    stateStore.finishTask(batchTask.id, {
      status: batchStatus === 'ok' ? 'ok' : batchStatus === 'partial' ? 'verify_failed' : 'failed',
      model_used: formatModelSpec(primaryTier.model, primaryTier.variant),
      succeeded_shards: succeeded,
      failed_shards: failed,
      summary: batchSummary,
      session_id: batchSessionId,
      modified_files: batchModifiedFiles,
      progress: batchProgress,
      error: batchStatus === 'ok' ? null : batchSummary,
      tool: 'route_swarm',
      async: Boolean(callOptions?.asyncTask),
      log_path: batchLogPath,
      duration_ms: durationMs,
      blackboard_id: scopeId || null,
      blackboard_summary: finalBlackboardSummary,
    });

    lastCall = {
      tool: 'route_swarm',
      model_used: formatModelSpec(primaryTier.model, primaryTier.variant),
      fallback_level: 0,
      duration_ms: durationMs,
      log_path: batchLogPath,
      timestamp: timestamp(),
    };

    return {
      batch_id: batchId,
      status: batchStatus,
      mode,
      profile: profileName,
      total: normalizedTasks.length,
      succeeded,
      failed,
      duration_ms: durationMs,
      log_path: batchLogPath,
      session_id: batchSessionId,
      progress: batchProgress,
      modified_files: batchModifiedFiles,
      results: shardOutputs,
      blackboard_id: scopeId || null,
      blackboard_summary: finalBlackboardSummary,
      ...(blackboardWarnings.length > 0 ? { blackboard_warnings: blackboardWarnings } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Tool 7: route_workflow (Declarative Multi-Stage Orchestration)
  // -------------------------------------------------------------------------
  async function routeWorkflow(input = {}, callOptions = {}) {
    if (isWorkerSubagentContext()) {
      return {
        status: 'failed',
        code: 'WORKER_FORBIDDEN',
        error:
          'Subagent workers are forbidden from orchestrating or resuming workflows; control belongs strictly to L0 orchestrator.',
      };
    }
    const startedAt = nowFn();
    const cfg = getConfig();
    const workspaceDir = resolveWorkspace(input.workspace_dir);
    const normalizedInput = { ...input, workspace_dir: workspaceDir };
    const resume = normalizedInput.resume === true;

    let resumeWorkflowId = null;
    let resumeCheckpoint = null;
    if (resume) {
      const rawWfId =
        typeof normalizedInput.workflow_id === 'string' ? normalizedInput.workflow_id.trim() : '';
      if (!rawWfId) {
        return {
          status: 'failed',
          error: 'resume requires workflow_id',
          code: 'INVALID_WORKFLOW_PLAN',
        };
      }
      try {
        resumeCheckpoint = loadWorkflowCheckpoint(cfg.log_dir, rawWfId);
      } catch (err) {
        return {
          status: 'failed',
          error: err?.message || String(err),
          code: err?.code || 'WORKFLOW_NOT_FOUND',
        };
      }
      if (!resumeCheckpoint) {
        return {
          status: 'failed',
          error: `Workflow checkpoint "${rawWfId}" not found`,
          code: 'WORKFLOW_NOT_FOUND',
        };
      }
      if (resumeCheckpoint.status !== 'paused_for_orchestrator') {
        return {
          status: 'failed',
          error: `Workflow "${rawWfId}" is not paused (status: ${resumeCheckpoint.status})`,
          code: 'WORKFLOW_NOT_PAUSED',
        };
      }
      resumeWorkflowId = rawWfId;
      normalizedInput.workflow_id = rawWfId;
    } else {
      try {
        validateWorkflowPlan(normalizedInput, cfg);
      } catch (err) {
        return {
          status: 'failed',
          error: err?.message || String(err),
          code: err?.code || 'INVALID_WORKFLOW_PLAN',
        };
      }
    }

    const buildStartInfo = (_taskId, startedAtIso) => {
      if (resume) {
        let existing = null;
        try {
          existing =
            stateStore.getTask(resumeWorkflowId, { reload: false }) ||
            stateStore.getTask(resumeWorkflowId);
        } catch {
          existing = null;
        }
        return {
          id: resumeWorkflowId,
          tool: 'route_workflow',
          title:
            existing?.title || resumeCheckpoint?.title || normalizedInput.title || resumeWorkflowId,
          input: { resume: true, workflow_id: resumeWorkflowId },
          workspace_dir: existing?.workspace_dir || workspaceDir,
          initial_tier: 'L0',
          initial_model: existing?.current_model || 'L0',
          workflow_id: resumeWorkflowId,
          blackboard_id:
            resumeCheckpoint?.blackboard_id || existing?.blackboard_id || null,
          workflow_state: existing?.workflow_state || undefined,
          blackboard_summary: existing?.blackboard_summary || undefined,
          summary: existing?.summary,
          progress: existing?.progress,
          log_dir: cfg.log_dir,
          started_at: startedAtIso,
        };
      }
      return {
        id: _taskId,
        tool: 'route_workflow',
        title: normalizedInput.title || normalizedInput.goal || _taskId,
        input: normalizedInput,
        workspace_dir: workspaceDir,
        initial_tier: 'L0',
        initial_model: 'L0',
        workflow_id: _taskId,
        log_dir: cfg.log_dir,
        started_at: startedAtIso,
      };
    };

    const backgroundCallOptions = resume
      ? { ...callOptions, taskId: resumeWorkflowId }
      : callOptions;

    if (normalizedInput.async === true) {
      return startBackgroundTask({
        tool: 'route_workflow',
        input: normalizedInput,
        callOptions: backgroundCallOptions,
        startInfo: buildStartInfo,
        run: (innerInput, innerCallOptions) => routeWorkflow(innerInput, innerCallOptions),
      });
    }

    const autoBackgroundResult = await maybeAutoBackground({
      tool: 'route_workflow',
      input: normalizedInput,
      callOptions: backgroundCallOptions,
      cfg,
      startInfo: buildStartInfo,
      run: (innerInput, innerCallOptions) => routeWorkflow(innerInput, innerCallOptions),
    });
    if (autoBackgroundResult) return autoBackgroundResult;

    const effectiveWorkflowId = resume
      ? resumeWorkflowId
      : callOptions?.taskId || generateTaskId('workflow');
    const workflowBlackboardId = resume
      ? resumeCheckpoint?.blackboard_id ||
        (typeof normalizedInput.blackboard_id === 'string' && normalizedInput.blackboard_id.trim()
          ? normalizedInput.blackboard_id.trim()
          : null)
      : typeof normalizedInput.blackboard_id === 'string' && normalizedInput.blackboard_id.trim()
        ? normalizedInput.blackboard_id.trim()
        : generateScopeId('bb', effectiveWorkflowId);
    const workflowInput = {
      ...normalizedInput,
      workflow_id: effectiveWorkflowId,
      ...(resume ? {} : { blackboard_id: workflowBlackboardId }),
    };

    if (resume) {
      try {
        stateStore.reopenTask(effectiveWorkflowId, { owner_pid: process.pid });
      } catch {
        /* non-fatal */
      }
    }

    const signal = callOptions?.signal || normalizedInput.signal || null;
    const onProgress =
      typeof callOptions?.onProgress === 'function' ? callOptions.onProgress : null;
    const withWorkflowLinkage = (fn) => (payload = {}, opts = {}) => {
      const linked = { ...payload, workflow_id: effectiveWorkflowId };
      if (workflowBlackboardId) linked.blackboard_id = workflowBlackboardId;
      return fn(linked, opts);
    };

    let result;
    try {
      result = await executeWorkflow({
        input: workflowInput,
        cfg,
        routerFns: {
          explore: withWorkflowLinkage(routeExplore),
          implement: withWorkflowLinkage(routeImplement),
          verify: withWorkflowLinkage(routeVerify),
          review: withWorkflowLinkage(routeReview),
          swarm: withWorkflowLinkage(routeSwarm),
        },
        blackboardStore,
        stateStore,
        taskId: effectiveWorkflowId,
        signal,
        onProgress,
        logDir: cfg.log_dir,
      });
    } catch (err) {
      const errorMsg = err?.message || String(err);
      const errorCode = err?.code || 'WORKFLOW_ERROR';
      const durationMs = Math.max(0, nowFn() - startedAt);
      lastCall = {
        tool: 'route_workflow',
        status: 'failed',
        workflow_id: effectiveWorkflowId,
        blackboard_id: null,
        duration_ms: durationMs,
        timestamp: timestamp(),
      };
      try {
        stateStore.finishTask(effectiveWorkflowId, {
          status: 'failed',
          workflow_id: effectiveWorkflowId,
          summary: errorMsg,
          error: errorMsg,
          progress: null,
          modified_files: [],
          tool: 'route_workflow',
          async: Boolean(callOptions?.asyncTask),
          duration_ms: durationMs,
          log_path: null,
        });
      } catch {
        /* non-fatal */
      }
      return {
        status: 'failed',
        error: errorMsg,
        code: errorCode,
        workflow_id: effectiveWorkflowId,
        duration_ms: durationMs,
      };
    }

    const durationMs = Number.isFinite(Number(result?.duration_ms))
      ? Number(result.duration_ms)
      : Math.max(0, nowFn() - startedAt);

    lastCall = {
      tool: 'route_workflow',
      status: result.status,
      workflow_id: result.workflow_id,
      blackboard_id: result.blackboard_id ?? null,
      duration_ms: durationMs,
      timestamp: timestamp(),
    };

    const workflowState = {
      workflow_id: result.workflow_id,
      title: normalizedInput.title || normalizedInput.goal || null,
      goal: normalizedInput.goal ?? normalizedInput.title ?? null,
      status: result.status,
      pause_reason: result.pause_reason ?? null,
      paused_stage_ids: Array.isArray(result.paused_stage_ids) ? result.paused_stage_ids : [],
      completed_stage_ids: Array.isArray(result.completed_stage_ids)
        ? result.completed_stage_ids
        : [],
      pending_stage_ids: Array.isArray(result.pending_stage_ids) ? result.pending_stage_ids : [],
      total_reworks: Number(result.total_reworks) || 0,
      max_total_reworks:
        Number(result.max_total_reworks) ||
        cfg.workflow?.max_total_reworks ||
        DEFAULT_WORKFLOW.max_total_reworks,
      stages: Array.isArray(result.stages) ? result.stages : [],
    };
    const finishTaskId = result.workflow_id || effectiveWorkflowId;
    try {
      stateStore.finishTask(finishTaskId, {
        status: result.status,
        workflow_id: result.workflow_id,
        stage_id: null,
        workflow_state: workflowState,
        blackboard_id: result.blackboard_id ?? null,
        blackboard_summary: result.blackboard_summary ?? null,
        modified_files: Array.isArray(result.modified_files) ? result.modified_files : [],
        summary: result.summary,
        error: result.status === 'failed' || result.status === 'cancelled' ? result.summary : null,
        progress: null,
        tool: 'route_workflow',
        async: Boolean(callOptions?.asyncTask),
        duration_ms: durationMs,
        log_path: result.log_path ?? null,
      });
    } catch {
      /* non-fatal */
    }
    return result;
  }

  async function routerBlackboard(input = {}) {
    const cfg = getConfig();
    blackboardStore.setLogDir(cfg.log_dir);
    const action =
      typeof input?.action === 'string' && input.action.trim() ? input.action.trim() : 'read';
    try {
      if (action === 'list') {
        const scopes = await blackboardStore.listScopes();
        return { status: 'ok', action: 'list', scopes };
      }
      if (action === 'read') {
        const scopeId = typeof input?.scope_id === 'string' ? input.scope_id.trim() : '';
        if (!scopeId) {
          return {
            status: 'failed',
            error: 'scope_id is required',
            code: 'INVALID_SCOPE_ID',
          };
        }
        const result = await blackboardStore.listEntries(scopeId, {
          type: input.type,
          status: input.status,
          severity: input.severity,
          stage_id: input.stage_id,
          authority: input.authority,
        });
        if (!result) {
          return {
            status: 'failed',
            error: 'Blackboard scope not found',
            code: 'BLACKBOARD_NOT_FOUND',
          };
        }
        return { status: 'ok', action: 'read', ...result };
      }
      if (action === 'write') {
        if (isWorkerSubagentContext()) {
          return {
            status: 'failed',
            code: 'WORKER_FORBIDDEN',
            error:
              'Subagent workers cannot invoke orchestrator blackboard write/resolve APIs; emit structured blackboard-entries in worker output instead.',
          };
        }
        const scopeId = typeof input?.scope_id === 'string' ? input.scope_id.trim() : '';
        const title = typeof input?.title === 'string' ? input.title.trim() : '';
        const content = typeof input?.content === 'string' ? input.content.trim() : '';
        if (!scopeId || !input?.type || !title || !content) {
          return {
            status: 'failed',
            error: 'scope_id, type, title and content are required',
            code: 'INVALID_BLACKBOARD_ENTRY',
          };
        }
        const res = await blackboardStore.appendEntry(
          scopeId,
          {
            type: input.type,
            severity: input.severity,
            title: input.title,
            content: input.content,
            refs: input.refs,
            contract_key: input.contract_key,
            stage_id: input.stage_id || null,
            resolves_entry_id: input.resolves_entry_id || null,
            author: 'L0',
            authority: 'orchestrator',
          },
          { allowOrchestrator: true },
        );
        return {
          status: 'ok',
          action: 'write',
          appended: res.appended,
          entry: res.entry,
          summary: res.summary,
        };
      }
      if (action === 'resolve') {
        if (isWorkerSubagentContext()) {
          return {
            status: 'failed',
            code: 'WORKER_FORBIDDEN',
            error:
              'Subagent workers cannot invoke orchestrator blackboard write/resolve APIs; emit structured blackboard-entries in worker output instead.',
          };
        }
        const scopeId = typeof input?.scope_id === 'string' ? input.scope_id.trim() : '';
        const entryId = typeof input?.entry_id === 'string' ? input.entry_id.trim() : '';
        if (!scopeId || !entryId) {
          return {
            status: 'failed',
            error: 'scope_id and entry_id are required',
            code: 'INVALID_BLACKBOARD_ENTRY',
          };
        }
        const res = await blackboardStore.resolveEntry(scopeId, entryId, {
          resolved_by: 'L0',
          decision_entry_id: input.decision_entry_id || null,
          allowOrchestrator: true,
        });
        return {
          status: 'ok',
          action: 'resolve',
          resolved: res.resolved !== false,
          entry: res.entry,
          summary: res.summary,
        };
      }
      return {
        status: 'failed',
        error: `Unsupported blackboard action: ${action}`,
        code: 'INVALID_BLACKBOARD_ACTION',
      };
    } catch (err) {
      return {
        status: 'failed',
        error: err?.message || String(err),
        code: err?.code || 'BLACKBOARD_ERROR',
      };
    }
  }

  // -------------------------------------------------------------------------
  // Async task handles: wait / cancel / task / recent tasks / shutdown
  // -------------------------------------------------------------------------

  function waitForBackgroundSettlement(handle, waitMs, signal = null) {
    if (!handle || !handle.promise) return Promise.resolve('done');
    if (waitMs <= 0) return Promise.resolve('timeout');
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      let abortHandler = null;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (abortHandler && signal) {
          try {
            signal.removeEventListener('abort', abortHandler);
          } catch {
            /* ignore */
          }
          abortHandler = null;
        }
      };
      const finish = (reason) => {
        if (done) return;
        done = true;
        cleanup();
        resolve(reason);
      };
      timer = setTimeout(() => finish('timeout'), waitMs);
      if (signal) {
        if (signal.aborted) {
          finish('aborted');
          return;
        }
        abortHandler = () => finish('aborted');
        try {
          signal.addEventListener('abort', abortHandler, { once: true });
        } catch {
          /* ignore */
        }
      }
      handle.promise.then(
        () => finish('done'),
        () => finish('done'),
      );
    });
  }

  function buildLiveProgress(handle) {
    return {
      status: 'running',
      async: true,
      task_id: handle.taskId,
      tool: handle.tool,
      session_id: handle.result?.session_id ?? handle.progress?.session_id ?? null,
      started_at: handle.started_at,
      progress: handle.progress ?? null,
      elapsed_ms: Math.max(0, nowFn() - handle.startedAt),
    };
  }

  function mergeTaskRecord(taskId, persisted, live) {
    if (!live) return persisted ? { ...persisted, task_id: persisted.id || taskId } : null;
    const base = persisted && typeof persisted === 'object' ? { ...persisted } : {};
    const result = live.result;
    const liveStatus = live.status === 'running' ? 'running' : result?.status || base.status || live.status;
    return {
      ...base,
      id: taskId,
      task_id: taskId,
      tool: live.tool || base.tool || null,
      status: liveStatus,
      async: true,
      started_at: live.started_at || base.started_at || null,
      updated_at: live.updated_at || base.updated_at || live.finished_at || live.started_at || null,
      finished_at: live.finished_at || base.finished_at || null,
      session_id:
        result?.session_id ??
        base.session_id ??
        live.progress?.session_id ??
        null,
      progress: live.progress ?? base.progress ?? null,
      summary: result?.summary ?? base.summary ?? null,
      modified_files: Array.isArray(result?.modified_files)
        ? result.modified_files
        : Array.isArray(base.modified_files)
          ? base.modified_files
          : [],
      error: live.error ?? result?.error ?? base.error ?? null,
      result: result ?? base.result,
    };
  }

  function prepareTaskState(input = {}) {
    const workspaceDir = resolveWorkspace(input?.workspace_dir);
    let cfg = null;
    try {
      cfg = getConfig(workspaceDir);
      if (cfg?.log_dir) stateStore.setLogDir(cfg.log_dir);
    } catch {
      /* non-fatal: fall back to existing log dir */
    }
    stateStore.reloadFromDisk();
    return { workspaceDir, cfg };
  }

  function isTaskTerminalStatus(status) {
    return status !== 'running' && status !== 'pending';
  }

  function isPidAlive(pid) {
    const n = Number(pid);
    if (!Number.isFinite(n) || n <= 0) return false;
    try {
      process.kill(n, 0);
      return true;
    } catch (err) {
      if (err && err.code === 'EPERM') return true;
      return false;
    }
  }

  function isProcessGroupAlive(pgid) {
    const n = Number(pgid);
    if (!Number.isFinite(n) || n <= 0) return false;
    try {
      process.kill(-n, 0);
      return true;
    } catch (err) {
      if (err && err.code === 'EPERM') return true;
      return false;
    }
  }

  function isTaskProcessIdentityValid(pidRaw, expectedStartTime) {
    const expected =
      typeof expectedStartTime === 'string'
        ? expectedStartTime.trim()
        : expectedStartTime !== null && expectedStartTime !== undefined
          ? String(expectedStartTime).trim()
          : '';
    if (!expected) return true;
    const pid = Number(pidRaw);
    if (!Number.isFinite(pid) || pid <= 0) return false;
    const actual = readProcStartTime(pid);
    return actual !== null && actual === expected;
  }

  function signalTaskProcess(pgidRaw, pidRaw, signal, expectedStartTime = null) {
    const pgid = Number(pgidRaw);
    const pid = Number(pidRaw);
    if (!isTaskProcessIdentityValid(pid, expectedStartTime)) return false;
    let sent = false;
    if (
      Number.isFinite(pgid) &&
      pgid > 0 &&
      pgid !== process.pid &&
      Number.isFinite(pid) &&
      pid > 0 &&
      pgid === pid
    ) {
      try {
        process.kill(-pgid, signal);
        sent = true;
      } catch (err) {
        if (err && err.code !== 'ESRCH' && err.code !== 'EPERM') {
          /* ignore */
        }
      }
    }
    if (Number.isFinite(pid) && pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, signal);
        sent = true;
      } catch (err) {
        if (err && err.code !== 'ESRCH' && err.code !== 'EPERM') {
          /* ignore */
        }
      }
    }
    return sent;
  }

  function detectAndMarkOrphan(taskId, task) {
    if (!task || task.status !== 'running') return null;
    const ownerPid = Number(task.owner_pid);
    const childPid = Number(task.child_pid);
    if (
      !Number.isFinite(ownerPid) ||
      ownerPid <= 0 ||
      ownerPid === process.pid ||
      !Number.isFinite(childPid) ||
      childPid <= 0
    ) {
      return null;
    }
    if (isPidAlive(ownerPid) || isPidAlive(childPid)) return null;
    const message = 'Task process exited unexpectedly (orphan detected)';
    const startedMs = Date.parse(task.started_at || '');
    try {
      stateStore.finishTask(taskId, {
        status: 'failed',
        summary: message,
        error: message,
        session_id: task.session_id ?? null,
        modified_files: Array.isArray(task.modified_files) ? task.modified_files : [],
        progress: task.progress ?? null,
        tool: task.tool,
        async: Boolean(task.async),
        duration_ms: Number.isFinite(startedMs)
          ? Math.max(0, nowFn() - startedMs)
          : Number(task.duration_ms) || 0,
      });
    } catch {
      /* non-fatal */
    }
    return stateStore.getTask(taskId, { reload: false });
  }

  async function routeWait(input = {}, callOptions = {}) {
    const taskId = typeof input?.task_id === 'string' && input.task_id.trim() ? input.task_id.trim() : null;
    if (!taskId) {
      return { status: 'not_found', task_id: null, error: 'task_id is required' };
    }
    prepareTaskState(input);
    const rawWait = Number(input?.wait_sec);
    const waitSec = Number.isFinite(rawWait) ? Math.min(120, Math.max(0, rawWait)) : 30;
    const waitMs = Math.round(waitSec * 1000);
    const live = backgroundTasks.get(taskId);
    if (live) {
      if (live.status !== 'running') {
        if (live.result) return live.result;
        const persisted = stateStore.getTask(taskId, { reload: false });
        if (persisted) return { ...persisted, task_id: persisted.id || taskId };
        return { status: live.status || 'done', task_id: taskId, tool: live.tool };
      }
      await waitForBackgroundSettlement(live, waitMs, callOptions?.signal || null);
      if (live.status !== 'running' && live.result) return live.result;
      return buildLiveProgress(live);
    }
    const deadlineMs = Date.now() + waitMs;
    for (;;) {
      stateStore.reloadFromDisk();
      const task = stateStore.getTask(taskId, { reload: false });
      if (!task) {
        return { status: 'not_found', task_id: taskId, error: 'Task not found' };
      }
      const orphanMarked = detectAndMarkOrphan(taskId, task);
      if (orphanMarked) return { ...orphanMarked, task_id: orphanMarked.id || taskId };
      if (isTaskTerminalStatus(task.status)) {
        return { ...task, task_id: task.id || taskId };
      }
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        return { ...task, task_id: task.id || taskId };
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, Math.max(10, remaining))));
    }
  }

  async function routeCancel(input = {}) {
    const taskId = typeof input?.task_id === 'string' && input.task_id.trim() ? input.task_id.trim() : null;
    if (!taskId) return { status: 'not_found', task_id: null, error: 'task_id is required' };
    prepareTaskState(input);
    const live = backgroundTasks.get(taskId);
    if (!live) {
      const persisted = stateStore.getTask(taskId, { reload: false });
      if (!persisted) return { status: 'not_found', task_id: taskId };
      if (isTaskTerminalStatus(persisted.status)) {
        return {
          status: 'already_finished',
          task_id: taskId,
          task_status: persisted.status,
          session_id: persisted.session_id ?? null,
          progress: persisted.progress ?? null,
          modified_files: Array.isArray(persisted.modified_files) ? persisted.modified_files : [],
        };
      }
      const childPgid = persisted.child_pgid ?? null;
      const childPid = persisted.child_pid ?? null;
      const childStartTime =
        typeof persisted.child_start_time === 'string' && persisted.child_start_time.trim()
          ? persisted.child_start_time.trim()
          : null;
      const identityMismatch =
        childStartTime !== null && !isTaskProcessIdentityValid(childPid, childStartTime);
      const termSent = identityMismatch
        ? false
        : signalTaskProcess(childPgid, childPid, 'SIGTERM', childStartTime);
      if (!identityMismatch && termSent) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (!isTaskProcessIdentityValid(childPid, childStartTime)) {
          /* PID was reused; refuse SIGKILL. */
        } else {
          const groupAlive =
            Number.isFinite(Number(childPgid)) &&
            Number(childPgid) > 0 &&
            Number(childPgid) === Number(childPid) &&
            isProcessGroupAlive(childPgid);
          const pidAlive = isPidAlive(childPid);
          if (groupAlive || pidAlive) {
            signalTaskProcess(childPgid, childPid, 'SIGKILL', childStartTime);
          }
        }
      }
      const startedMs = Date.parse(persisted.started_at || '');
      try {
        stateStore.finishTask(taskId, {
          status: 'cancelled',
          summary: identityMismatch
            ? 'Cancelled (cross-process); child PID identity mismatch, refused to signal'
            : 'Cancelled (cross-process)',
          error: 'Cancelled',
          cancel_reason: 'cancelled_cross_process',
          session_id: persisted.session_id ?? null,
          modified_files: Array.isArray(persisted.modified_files) ? persisted.modified_files : [],
          progress: persisted.progress ?? null,
          tool: persisted.tool,
          async: Boolean(persisted.async),
          duration_ms: Number.isFinite(startedMs)
            ? Math.max(0, nowFn() - startedMs)
            : Number(persisted.duration_ms) || 0,
        });
      } catch {
        /* non-fatal */
      }
      const updated = stateStore.getTask(taskId, { reload: false }) || persisted;
      return {
        status: 'cancelled',
        cancelled_cross_process: true,
        settled: true,
        task_id: taskId,
        task_status: 'cancelled',
        cancel_reason: 'cancelled_cross_process',
        session_id: updated.session_id ?? persisted.session_id ?? null,
        progress: updated.progress ?? persisted.progress ?? null,
        modified_files: Array.isArray(updated.modified_files) ? updated.modified_files : [],
      };
    }
    if (live.status !== 'running') {
      const result = live.result;
      const persisted = stateStore.getTask(taskId, { reload: false });
      return {
        status: 'already_finished',
        task_id: taskId,
        task_status: result?.status ?? persisted?.status ?? live.status,
        session_id: result?.session_id ?? persisted?.session_id ?? live.progress?.session_id ?? null,
        progress: live.progress ?? result?.progress_check?.progress ?? persisted?.progress ?? null,
        modified_files: Array.isArray(result?.modified_files)
          ? result.modified_files
          : Array.isArray(persisted?.modified_files)
            ? persisted.modified_files
            : [],
      };
    }
    try {
      live.controller.abort();
    } catch {
      /* ignore */
    }
    const settleState = await waitForBackgroundSettlement(live, 1500, null);
    const result = live.result;
    const persisted = stateStore.getTask(taskId, { reload: false });
    const stillRunning = settleState !== 'done' || live.status === 'running';
    if (stillRunning) {
      return {
        status: 'cancelling',
        settled: false,
        task_id: taskId,
        session_id:
          live.progress?.session_id ?? persisted?.session_id ?? result?.session_id ?? null,
        progress: live.progress ?? persisted?.progress ?? null,
        modified_files: [],
      };
    }
    return {
      status: 'cancelled',
      settled: true,
      task_id: taskId,
      session_id:
        result?.session_id ??
        persisted?.session_id ??
        live.progress?.session_id ??
        null,
      progress: live.progress ?? result?.progress_check?.progress ?? result?.progress ?? persisted?.progress ?? null,
      modified_files: Array.isArray(result?.modified_files)
        ? result.modified_files
        : Array.isArray(persisted?.modified_files)
          ? persisted.modified_files
          : [],
    };
  }

  function routerTask(input = {}) {
    const taskId = typeof input?.task_id === 'string' && input.task_id.trim() ? input.task_id.trim() : null;
    if (!taskId) return null;
    prepareTaskState(input);
    const persisted = stateStore.getTask(taskId, { reload: false });
    const live = backgroundTasks.get(taskId) || null;
    const merged = mergeTaskRecord(taskId, persisted, live);
    return merged || null;
  }

  function routerRecentTasks(input = {}) {
    prepareTaskState(input);
    const opts = input && typeof input === 'object' ? input : {};
    const limitRaw = Number(opts.limit);
    const limit =
      Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 10;
    const statusFilter = opts.status || null;
    const toolFilter = opts.tool || null;
    const persistedList = stateStore.listRecentTasks({
      limit,
      status: statusFilter,
      tool: toolFilter,
      reload: false,
    });
    const records = new Map();
    for (const task of persistedList) {
      if (task && task.id) records.set(task.id, { ...task, task_id: task.id });
    }
    for (const [id, live] of backgroundTasks.entries()) {
      const persisted = records.get(id) || stateStore.getTask(id, { reload: false });
      const merged = mergeTaskRecord(id, persisted, live);
      if (!merged) continue;
      if (statusFilter && merged.status !== statusFilter) continue;
      if (toolFilter && merged.tool !== toolFilter) continue;
      records.set(id, merged);
    }
    const list = [...records.values()];
    list.sort((a, b) => {
      const aTime = Date.parse(a.updated_at || a.started_at || '') || 0;
      const bTime = Date.parse(b.updated_at || b.started_at || '') || 0;
      if (bTime !== aTime) return bTime - aTime;
      return String(b.updated_at || b.started_at || '').localeCompare(String(a.updated_at || a.started_at || ''));
    });
    return list.slice(0, limit);
  }

  async function shutdown() {
    const active = [...backgroundTasks.values()].filter((h) => h && h.status === 'running');
    for (const handle of active) {
      try {
        handle.controller.abort();
      } catch {
        /* ignore */
      }
    }
    if (active.length > 0) {
      await Promise.race([
        Promise.allSettled(active.map((h) => h.promise)),
        new Promise((resolve) => {
          const t = setTimeout(resolve, 1500);
          if (t.unref) t.unref();
        }),
      ]);
    }
    return { aborted: active.length };
  }

  // -------------------------------------------------------------------------
  // Tool 6: router_status
  // -------------------------------------------------------------------------
  async function routerStatus() {
    const startedAt = nowFn();
    let cfg;
    try {
      cfg = getConfig();
    } catch (err) {
      return {
        status: 'error',
        opencode_connected: false,
        opencode_version: null,
        hot_server: { online: false, url: null, mode: 'standalone' },
        tiers: null,
        error: err?.message || String(err),
        config_path: path.resolve(expandHome(configPath)),
        max_output_chars: null,
        log_dir: null,
        workflow: null,
        blackboard: null,
        last_call: lastCall,
        timestamp: timestamp(),
      };
    }

    let opencodeVersion = 'unavailable';
    let versionAvailable = false;
    if (getVersionImpl) {
      try {
        const info = normalizeVersionResult(await getVersionImpl());
        opencodeVersion = info.version;
        versionAvailable = info.available;
      } catch {
        opencodeVersion = 'unavailable';
        versionAvailable = false;
      }
    } else {
      const verRes = await execCommandImpl('opencode --version', { timeoutSec: 5, env: {} });
      opencodeVersion = firstLine(`${verRes?.stdout || ''}\n${verRes?.stderr || ''}`);
      if (!opencodeVersion || verRes?.timedOut) {
        opencodeVersion = verRes?.timedOut ? 'unavailable (timeout)' : 'unavailable';
      } else if (verRes.exitCode !== 0 && !opencodeVersion) {
        opencodeVersion = 'unavailable';
      } else {
        versionAvailable =
          verRes?.exitCode === 0 || verRes?.exitCode === undefined || verRes?.exitCode === null;
      }
    }

    const server = await detectServerNow(cfg);
    const describeTier = (tier, level, name) => {
      const info = {
        level,
        name,
        model: tier.model ?? null,
        variant: tier.variant ?? '',
        model_spec: formatModelSpec(tier.model, tier.variant),
        reasoning_effort: tier.reasoning_effort ?? '',
        timeout_sec: tier.timeout_sec ?? null,
        max_context_hint: tier.max_context_hint ?? null,
      };
      if (tier.max_fix_rounds !== undefined) info.max_fix_rounds = tier.max_fix_rounds;
      if (tier.free !== undefined) info.free = Boolean(tier.free);
      return info;
    };
    const describeChain = (list) =>
      Array.isArray(list)
        ? list.map((entry, idx) => describeTier(entry, idx, entry.name || `chain_${idx + 1}`))
        : [];

    return {
      status: 'ok',
      opencode_connected: Boolean(server.online || versionAvailable),
      opencode_version: opencodeVersion,
      hot_server: sanitizeServerInfo(server),
      config_path: path.resolve(expandHome(configPath)),
      routing_policy: cfg.routing_policy,
      concurrency: cfg.concurrency,
      workflow: cfg.workflow,
      blackboard: cfg.blackboard,
      active_concurrency: inFlightSubagents,
      concurrency_mode: inFlightSubagents >= 2 ? 'multi' : 'single',
      dashboard: {
        ...cfg.dashboard,
        url: cfg.dashboard.enabled ? `http://${cfg.dashboard.host}:${cfg.dashboard.port}` : null,
      },
      tiers: {
        explore: { ...cfg.explore },
        coder: { ...cfg.coder },
        critic: { ...cfg.critic },
        review_scout: { ...cfg.review_scout },
        verify: { ...cfg.verify },
        swarm: { ...cfg.swarm },
        fallback_chain: cfg.fallback_chain.map((entry) => ({ ...entry })),
      },
      max_output_chars: cfg.max_output_chars,
      log_dir: cfg.log_dir,
      server: sanitizeServerInfo(server),
      verify: { ...cfg.verify },
      explore: {
        ...describeTier(cfg.explore, 0, 'explore'),
        single_chain: describeChain(cfg.explore.single_chain),
        multi_chain: describeChain(cfg.explore.multi_chain),
      },
      coder: {
        ...describeTier(cfg.coder, 0, 'coder'),
        single_chain: describeChain(cfg.coder.single_chain),
        multi_chain: describeChain(cfg.coder.multi_chain),
      },
      critic: {
        ...describeTier(cfg.critic, 0, 'critic'),
        multimodal: describeTier(
          cfg.critic.multimodal || DEFAULT_CRITIC.multimodal,
          0,
          'critic_multimodal',
        ),
      },
      review_scout: {
        ...describeTier(cfg.review_scout, 0, 'review_scout'),
        enabled: cfg.review_scout.enabled !== false,
        single_chain: describeChain(cfg.review_scout.single_chain),
        multi_chain: describeChain(cfg.review_scout.multi_chain),
      },
      swarm: {
        default_profile: cfg.swarm.default_profile,
        max_concurrency: cfg.swarm.max_concurrency,
        profiles: Object.fromEntries(
          Object.entries(cfg.swarm.profiles || {}).map(([k, v]) => [k, describeTier(v, 0, k)]),
        ),
        single_chain: [],
        multi_chain: [],
      },
      fallback_chain: cfg.fallback_chain.map((entry, idx) =>
        describeTier(entry, idx + 1, entry.name || `fallback_${idx + 1}`),
      ),
      last_call: lastCall,
      duration_ms: Math.max(0, nowFn() - startedAt),
    };
  }

  return {
    get configPath() {
      return configPath;
    },
    get lastCall() {
      return lastCall;
    },
    get stateStore() {
      return stateStore;
    },
    get blackboardStore() {
      return blackboardStore;
    },
    loadConfig: () => getConfig(),
    routeExplore,
    routeImplement,
    routeVerify,
    routeReview,
    routeSwarm,
    routeWorkflow,
    routerBlackboard,
    routeWait,
    routeCancel,
    routerTask,
    routerRecentTasks,
    shutdown,
    routerStatus,
  };
}

export default createRouter;
