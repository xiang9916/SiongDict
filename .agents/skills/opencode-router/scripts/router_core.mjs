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
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  model: 'opencode-go/hy4-flash',
  variant: 'none',
  reasoning_effort: 'none',
  timeout_sec: 90,
  max_context_hint: 983040,
};
export const DEFAULT_CODER = {
  model: 'opencode-go/deepseek-v4.1-flash',
  variant: 'high',
  reasoning_effort: 'high',
  timeout_sec: 300,
  max_context_hint: 1000000,
  max_fix_rounds: 2,
};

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
  const fallbackChain = Array.isArray(parsed.fallback_chain)
    ? parsed.fallback_chain.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    : [];
  return {
    ...parsed,
    explore: { ...DEFAULT_EXPLORE, ...exploreObj },
    coder: { ...DEFAULT_CODER, ...coderObj },
    fallback_chain: fallbackChain.map((entry) => ({ ...entry })),
    max_output_chars: clampPositiveInt(parsed.max_output_chars, DEFAULT_MAX_OUTPUT_CHARS),
    opencode_server_url:
      typeof parsed.opencode_server_url === 'string' && parsed.opencode_server_url.trim()
        ? parsed.opencode_server_url.trim()
        : DEFAULT_SERVER_URL,
    log_dir: expandHome(parsed.log_dir || DEFAULT_LOG_DIR),
  };
}

export function formatModelSpec(model, variant) {
  const base = typeof model === 'string' ? model : String(model ?? '');
  return variant && base && !base.includes('#') ? `${base}#${variant}` : model;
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

function extractErrorMessage(err) {
  if (err === null || err === undefined) return '';
  if (typeof err === 'string') return err.trim();
  if (typeof err === 'number' || typeof err === 'boolean') return String(err);
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === 'object') {
    if (typeof err.message === 'string' && err.message.trim()) {
      const name = typeof err.name === 'string' ? err.name.trim() : '';
      if (name && !err.message.includes(name)) return `${name}: ${err.message.trim()}`;
      return err.message.trim();
    }
    if (typeof err.data === 'string' && err.data.trim()) return err.data.trim();
    if (err.data && typeof err.data === 'object') {
      const nested = extractErrorMessage(err.data);
      if (nested) return nested;
    }
    if (typeof err.error === 'string' && err.error.trim()) return err.error.trim();
    if (err.error && typeof err.error === 'object') {
      const nested = extractErrorMessage(err.error);
      if (nested) return nested;
    }
    if (typeof err.detail === 'string' && err.detail.trim()) return err.detail.trim();
    if (typeof err.reason === 'string' && err.reason.trim()) return err.reason.trim();
    if (typeof err.text === 'string' && err.text.trim()) return err.text.trim();
    if (typeof err.name === 'string' && err.name.trim()) return err.name.trim();
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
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
    steps,
    reasoningCharsStripped: reasoningChars,
  };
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
    re: /\b429\b|rate[ _-]?limit|quota exceeded|quota exhausted|insufficient quota|usage limit|too many requests|insufficient credit|out of credits?|\bcredits?\b|limit exceeded/i,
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
export function classifyError(exitCode, parsedError, stderr = '', stdout = '') {
  const errText =
    typeof parsedError === 'string' ? parsedError : extractErrorMessage(parsedError);
  const code = Number(exitCode);
  if (code === 0 && !errText.trim()) {
    return { shouldFallback: false, category: 'none', reason: 'exit code 0' };
  }
  const haystack = [errText, stderr || '', stdout || ''].filter((s) => s !== '').join('\n');
  for (const rule of ERROR_RULES) {
    const match = rule.re.exec(haystack);
    if (match) {
      return {
        shouldFallback: true,
        category: rule.category,
        reason: buildReason(rule.category, match, haystack, errText, stderr, stdout, exitCode),
      };
    }
  }
  return {
    shouldFallback: false,
    category: 'unknown',
    reason: buildReason('unknown', null, haystack, errText, stderr, stdout, exitCode),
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
  const { cwd = process.cwd(), timeoutSec = 60, env = {} } = options;
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    let killTimer = null;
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
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      let exitCode = code;
      if (timedOut) exitCode = 124;
      else if (code === null || code === undefined) exitCode = 1;
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - startedAt,
      });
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
 * Detects whether a hot OpenCode server is available.
 *  1. custom `config.opencode_server_url` reachable -> custom-server
 *  2. `opencode service status` prints an http:// URL -> background-service
 *  3. otherwise -> standalone
 */
export async function detectHotServer(config, deps = {}) {
  const probe = deps.probeUrl || probeUrl;
  const exec = deps.execCommand || execShellCommand;
  const env = deps.env || {};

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
    // ignore; fall through to standalone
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
  const { args = [], cwd = process.cwd(), timeoutSec = 300, env = {} } = payload;
  const spawnFn = deps.spawn || spawn;
  const nowFn = deps.now || (() => Date.now());

  return new Promise((resolve) => {
    const startedAt = nowFn();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    let killTimer = null;
    let child; // eslint-disable-line prefer-const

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
        durationMs: Math.max(0, nowFn() - startedAt),
      });
      return;
    }

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      let exitCode = code;
      if (timedOut) exitCode = 124;
      else if (code === null || code === undefined) exitCode = 1;
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
        durationMs: Math.max(0, nowFn() - startedAt),
      });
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

    const ms = Math.max(10, (Number(timeoutSec) > 0 ? Number(timeoutSec) : 300) * 1000);
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killProcessGroup(child);
      killTimer = setTimeout(() => finish(124), 300);
      if (killTimer.unref) killTimer.unref();
    }, ms);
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
  let exitCode = r.exitCode ?? r.exit_code ?? r.code;
  if (exitCode === null || exitCode === undefined) exitCode = timedOut ? 124 : 0;
  else exitCode = Number(exitCode);
  if (!Number.isFinite(exitCode)) exitCode = timedOut ? 124 : 1;
  const duration = Number(r.durationMs ?? r.duration_ms ?? 0);
  return {
    exitCode,
    stdout: toResultText(r.stdout),
    stderr: toResultText(r.stderr),
    timedOut,
    durationMs: Number.isFinite(duration) && duration >= 0 ? duration : 0,
  };
}

/**
 * Generic process runner with stdin ignored and a hard timeout that SIGKILLs
 * the whole detached process group. Useful for direct callers/tests too.
 * Signature: runProcess(command, args, options) -> { exitCode, stdout, stderr, timedOut, durationMs }
 */
export function runProcess(command, args = [], options = {}) {
  if (command && typeof command === 'object' && !Array.isArray(command)) {
    const payload = command;
    return runProcess(payload.command || 'opencode', payload.args || [], {
      cwd: payload.cwd,
      env: payload.env,
      timeoutMs: payload.timeoutMs,
      timeoutSec: payload.timeoutSec,
      detached: payload.detached,
    });
  }

  const opts = options && typeof options === 'object' ? options : {};
  const cwd = opts.cwd || process.cwd();
  const env = buildChildEnv(opts.env || {});
  const stdio = ['ignore', 'pipe', 'pipe'];
  const msRaw = Number(opts.timeoutMs);
  const secRaw = Number(opts.timeoutSec);
  const timeoutMs =
    Number.isFinite(msRaw) && msRaw > 0
      ? Math.max(10, Math.round(msRaw))
      : Number.isFinite(secRaw) && secRaw > 0
        ? Math.max(10, Math.round(secRaw * 1000))
        : 0;
  const detached = opts.detached !== undefined ? Boolean(opts.detached) : process.platform !== 'win32';

  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    let killTimer = null;
    let child;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      let exitCode = code;
      if (timedOut) exitCode = 124;
      else if (exitCode === null || exitCode === undefined) exitCode = 1;
      const durationMs = Math.max(0, Date.now() - startedAt);
      resolve({ exitCode, stdout, stderr, timedOut, durationMs, duration_ms: durationMs });
    };

    try {
      child = spawn(String(command), Array.isArray(args) ? args : [], { cwd, env, stdio, detached });
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedAt);
      resolve({
        exitCode: 127,
        stdout: '',
        stderr: `spawn error: ${err?.message || err}`,
        timedOut: false,
        durationMs,
        duration_ms: durationMs,
      });
      return;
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
  const rand = Math.random().toString(36).slice(2, 8);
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
  const serverDeps = { probeUrl: probeUrlImpl, execCommand: execCommandImpl };

  let lastCall = null;

  function getConfig() {
    return loadConfig(configPath);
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
          return { online, url: raw.url ?? null, mode };
        }
      } catch {
        // fall through to standalone
      }
      return { online: false, url: null, mode: 'standalone' };
    }
    return detectHotServer(cfg, serverDeps);
  }

  function timestamp() {
    return new Date(nowFn()).toISOString();
  }

  function tierList(cfg, kind) {
    const fallbacks = cfg.fallback_chain.map((entry, idx) => ({
      ...entry,
      name: entry.name || `fallback_${idx + 1}`,
    }));
    if (kind === 'explore') {
      return [{ ...cfg.explore, name: 'explore' }, ...fallbacks];
    }
    return [{ ...cfg.coder, name: 'coder' }, ...fallbacks];
  }

  function buildRunArgs(mode, modelSpec, server, prompt) {
    const args = ['run', '--model', modelSpec];
    if (mode === 'explore') {
      args.push('--agent', 'plan');
    } else if (mode === 'implement') {
      args.push('--auto');
    }
    args.push('--archived', '--format', 'json');
    if (server && server.mode === 'custom-server' && server.url) {
      args.push('--server', server.url);
    } else if (!server || server.mode === 'standalone') {
      args.push('--standalone');
    }
    // background-service: `opencode run` auto-connects to the running service
    args.push(prompt);
    return args;
  }

  async function runTierSequence({ tiers, prompt, mode, workspaceDir, server }) {
    const attempts = [];
    const fallbackReasons = [];
    const estimatedTokens = estimatePromptTokens(prompt);
    let lastFailure = null;

    for (let level = 0; level < tiers.length; level++) {
      const tier = tiers[level];
      const label = tier.name || `level_${level}`;

      // Context-budget pre-check for fallback entries (never for the primary tier).
      if (level > 0 && tier.max_context_hint && estimatedTokens > Number(tier.max_context_hint) * 0.9) {
        const reason = `skipped ${label}: estimated context exceeds ${tier.max_context_hint} (estimated ${estimatedTokens} tokens)`;
        fallbackReasons.push(reason);
        attempts.push({
          level,
          name: label,
          model: formatModelSpec(tier.model, tier.variant),
          skipped: true,
          reason: `estimated context exceeds ${tier.max_context_hint}`,
        });
        continue;
      }

      let variant = tier.variant;
      let variantRetried = false;

      for (let tryIdx = 0; tryIdx < 2; tryIdx++) {
        const spec = formatModelSpec(tier.model, variant);
        const args = buildRunArgs(mode, spec, server, prompt);
        const timeoutSec = Number(tier.timeout_sec) > 0 ? Number(tier.timeout_sec) : 300;
        let res;
        if (runProcessImpl) {
          try {
            res = normalizeExecResult(
              await runProcessImpl('opencode', args, {
                cwd: workspaceDir,
                env: buildChildEnv({}),
                timeoutMs: timeoutSec * 1000,
                timeoutSec,
                timeout_sec: timeoutSec,
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: process.platform !== 'win32',
              }),
            );
          } catch (err) {
            res = {
              exitCode: 127,
              stdout: '',
              stderr: `Failed to spawn opencode: ${err?.message || err}`,
              timedOut: false,
              durationMs: 0,
            };
          }
        } else {
          res = await runOpenCodeProcess(
            { args, cwd: workspaceDir, timeoutSec, env: {} },
            { spawn: spawnImpl, now: nowFn },
          );
        }
        const parsed = parseOpenCodeJsonOutput(res.stdout);
        const parsedError = parsed.errors.length > 0
          ? parsed.errors.join(' | ')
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
          : classifyError(res.timedOut ? 124 : res.exitCode, parsedError, safeStderr, safeStdout);

        attempts.push({
          level,
          name: label,
          model: spec,
          args,
          exit_code: res.exitCode,
          timed_out: res.timedOut,
          duration_ms: res.durationMs,
          ok,
          classification: classification.category,
          reason: classification.reason,
          session_id: parsed.sessionID,
          text_length: parsed.text.length,
          tokens: parsed.tokens,
          stdout: res.stdout,
          stderr: res.stderr,
        });

        if (ok) {
          return {
            ok: true,
            tier,
            tierLabel: label,
            level,
            spec,
            result: res,
            parsed,
            attempts,
            fallbackReasons,
            estimatedTokens,
          };
        }

        lastFailure = {
          level,
          tier,
          tierLabel: label,
          spec,
          result: res,
          parsed,
          parsedError,
          classification,
        };

        // Variant unavailable: retry the same model once without the #variant suffix.
        if (classification.category === 'variant_unavailable' && tier.variant && !variantRetried) {
          variantRetried = true;
          variant = '';
          fallbackReasons.push(`variant_unavailable on ${spec}; retrying ${tier.model} without #variant`);
          continue;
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
  async function routeExplore(input = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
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

    const targetPaths = normalizeStringList(input.target_paths);
    const requestedMax = Number(input.max_chars);
    const maxChars = Math.min(
      Number.isFinite(requestedMax) && requestedMax > 0 ? Math.floor(requestedMax) : cfg.max_output_chars,
      cfg.max_output_chars,
    );
    const prompt = buildExplorePrompt({ workspaceDir, question, targetPaths });
    const server = await detectServerNow(cfg);
    const seq = await runTierSequence({
      tiers: tierList(cfg, 'explore'),
      prompt,
      mode: 'explore',
      workspaceDir,
      server,
    });
    const durationMs = Math.max(0, nowFn() - startedAt);

    const status = seq.ok ? 'ok' : 'failed';
    const modelUsed = seq.ok ? seq.spec : (seq.failure?.spec ?? null);
    const fallbackLevel = seq.ok ? seq.level : (seq.failure?.level ?? 0);
    const summaryText = seq.ok ? seq.parsed.text.trim() : buildFailureSummary(seq.failure, seq.fallbackReasons);
    const sessionId = seq.ok ? seq.parsed.sessionID : null;
    const lastAttempt = [...seq.attempts].reverse().find((a) => !a.skipped);

    const logPath = writeFullLog(cfg.log_dir, 'route_explore', {
      duration_ms: durationMs,
      metadata: {
        workspace_dir: workspaceDir,
        question,
        target_paths: targetPaths,
        max_chars: maxChars,
        server,
        estimated_prompt_tokens: seq.estimatedTokens,
        status,
        model_used: modelUsed,
        fallback_level: fallbackLevel,
        fallback_reasons: seq.fallbackReasons,
        session_id: sessionId,
      },
      request: prompt,
      attempts: seq.attempts,
      stdout: lastAttempt?.stdout,
      stderr: lastAttempt?.stderr,
    });
    const summary = truncateOutput(summaryText, maxChars, logPath);

    lastCall = {
      tool: 'route_explore',
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      duration_ms: durationMs,
      log_path: logPath,
      timestamp: timestamp(),
    };

    return {
      status,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      summary,
      session_id: sessionId,
      timed_out: Boolean(!seq.ok && seq.failure?.result?.timedOut),
      log_path: logPath,
      duration_ms: durationMs,
    };
  }

  // -------------------------------------------------------------------------
  // Tool 2: route_implement
  // -------------------------------------------------------------------------
  async function routeImplement(input = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
    const workspaceDir = resolveWorkspace(input.workspace_dir);
    const spec = String(input.spec ?? '').trim();
    const allowedFiles = normalizeStringList(input.allowed_files);
    const verifyCommand = typeof input.verify_command === 'string' ? input.verify_command.trim() : '';

    if (!spec) {
      return {
        status: 'failed',
        model_used: null,
        fallback_level: 0,
        fallback_reasons: [],
        modified_files: [],
        git_diff_stat: '',
        summary: 'spec is required',
        verify_exit_code: null,
        verify_errors: '',
        log_path: null,
        duration_ms: 0,
      };
    }

    const maxFixRounds = clampPositiveInt(cfg.coder.max_fix_rounds, 2);
    const prompt = buildImplementPrompt({
      workspaceDir,
      spec,
      allowedFiles,
      verifyCommand,
      maxFixRounds,
    });
    const server = await detectServerNow(cfg);
    const seq = await runTierSequence({
      tiers: tierList(cfg, 'implement'),
      prompt,
      mode: 'implement',
      workspaceDir,
      server,
    });

    let status = seq.ok ? 'ok' : 'failed';
    const modelUsed = seq.ok ? seq.spec : (seq.failure?.spec ?? null);
    const fallbackLevel = seq.ok ? seq.level : (seq.failure?.level ?? 0);
    const summaryText = seq.ok ? seq.parsed.text.trim() : buildFailureSummary(seq.failure, seq.fallbackReasons);

    let modifiedFiles = [];
    let gitDiffStat = '';
    let verifyExitCode = null;
    let verifyErrors = '';
    let gitStatusRaw = '(not run)';
    let gitDiffRaw = '(not run)';
    let verifyStdout = '';
    let verifyStderr = '';
    let verifyDurationMs = null;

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

    if (verifyCommand) {
      const verifyTimeout = Number(cfg.coder.timeout_sec) > 0 ? Number(cfg.coder.timeout_sec) : 300;
      const vres = await execCommandImpl(verifyCommand, {
        cwd: workspaceDir,
        timeoutSec: verifyTimeout,
        env: {},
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

    const durationMs = Math.max(0, nowFn() - startedAt);
    const lastAttempt = [...seq.attempts].reverse().find((a) => !a.skipped);
    const extraSections = [
      `## git status --short\n${gitStatusRaw}`,
      `## git diff --stat\n${gitDiffRaw}`,
    ];
    if (verifyCommand) {
      extraSections.push(
        `## verify command: ${verifyCommand}\nexit_code: ${verifyExitCode}\nduration_ms: ${verifyDurationMs}\n--- stdout ---\n${verifyStdout}\n--- stderr ---\n${verifyStderr}`,
      );
    } else {
      extraSections.push('## verify command\n(none)');
    }

    const logPath = writeFullLog(cfg.log_dir, 'route_implement', {
      duration_ms: durationMs,
      metadata: {
        workspace_dir: workspaceDir,
        spec,
        allowed_files: allowedFiles,
        verify_command: verifyCommand || null,
        server,
        estimated_prompt_tokens: seq.estimatedTokens,
        status,
        model_used: modelUsed,
        fallback_level: fallbackLevel,
        fallback_reasons: seq.fallbackReasons,
        modified_files: modifiedFiles,
        verify_exit_code: verifyExitCode,
        verify_duration_ms: verifyDurationMs,
      },
      request: prompt,
      attempts: seq.attempts,
      extra: extraSections.join('\n\n'),
      stdout: lastAttempt?.stdout,
      stderr: lastAttempt?.stderr,
    });

    const summary = truncateOutput(summaryText, cfg.max_output_chars, logPath);

    lastCall = {
      tool: 'route_implement',
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      duration_ms: durationMs,
      log_path: logPath,
      timestamp: timestamp(),
    };

    return {
      status,
      model_used: modelUsed,
      fallback_level: fallbackLevel,
      fallback_reasons: seq.fallbackReasons,
      modified_files: modifiedFiles,
      git_diff_stat: gitDiffStat,
      summary,
      verify_exit_code: verifyExitCode,
      verify_errors: verifyErrors,
      log_path: logPath,
      duration_ms: durationMs,
    };
  }

  // -------------------------------------------------------------------------
  // Tool 3: route_verify
  // -------------------------------------------------------------------------
  async function routeVerify(input = {}) {
    const startedAt = nowFn();
    const cfg = getConfig();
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

    const server = await detectServerNow(cfg);
    const commandLike = looksLikeShellCommand(commandOrGoal);
    const coderTimeoutSec = Number(cfg.coder.timeout_sec) > 0 ? Number(cfg.coder.timeout_sec) : 300;
    const maxFixRounds = clampPositiveInt(cfg.coder.max_fix_rounds, 2);

    let direct = null;
    let exitCode = null;

    if (commandLike) {
      direct = await execCommandImpl(commandOrGoal, {
        cwd: workspaceDir,
        timeoutSec: coderTimeoutSec,
        env: {},
      });
      exitCode = direct.timedOut ? 124 : direct.exitCode;

      if (!direct.timedOut && direct.exitCode === 0) {
        // Fast path: shell command passed, zero model tokens spent.
        const durationMs = Math.max(0, nowFn() - startedAt);
        const logPath = writeFullLog(cfg.log_dir, 'route_verify', {
          duration_ms: durationMs,
          metadata: {
            workspace_dir: workspaceDir,
            command_or_goal: commandOrGoal,
            mode: 'direct-shell',
            exit_code: 0,
            server,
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

    // L1: explore tier compresses logs / assesses the goal.
    const evidenceBlock = buildVerifyEvidence({ commandLike, commandOrGoal, exitCode, direct });
    const explorePrompt = buildExploreAnalysisPrompt({ workspaceDir, evidenceBlock });
    const exploreSeq = await runTierSequence({
      tiers: tierList(cfg, 'explore'),
      prompt: explorePrompt,
      mode: 'explore',
      workspaceDir,
      server,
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
        workspace_dir: workspaceDir,
        command_or_goal: commandOrGoal,
        command_like: commandLike,
        direct_exit_code: exitCode,
        direct_timed_out: Boolean(direct?.timedOut),
        direct_duration_ms: direct?.durationMs ?? null,
        server,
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
    };
  }

  // -------------------------------------------------------------------------
  // Tool 4: router_status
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
      return info;
    };

    return {
      status: 'ok',
      opencode_connected: Boolean(server.online || versionAvailable),
      opencode_version: opencodeVersion,
      hot_server: server,
      config_path: path.resolve(expandHome(configPath)),
      tiers: {
        explore: { ...cfg.explore },
        coder: { ...cfg.coder },
        fallback_chain: cfg.fallback_chain.map((entry) => ({ ...entry })),
      },
      max_output_chars: cfg.max_output_chars,
      log_dir: cfg.log_dir,
      server,
      explore: describeTier(cfg.explore, 0, 'explore'),
      coder: describeTier(cfg.coder, 0, 'coder'),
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
    loadConfig: () => getConfig(),
    routeExplore,
    routeImplement,
    routeVerify,
    routerStatus,
  };
}

export default createRouter;
