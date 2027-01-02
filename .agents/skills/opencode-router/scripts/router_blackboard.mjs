/**
 * Scoped blackboard store for multi-agent workflows and swarm batches.
 *
 * Zero-dependency ES module:
 * - Path-safe, task-scoped JSON stores under `<logDir>/blackboards/`.
 * - Async in-process mutex + cross-process lockfile (no sync event-loop spin).
 * - Strict control-plane boundary: shared facts only, never task dispatch.
 * - Read-only archived scopes, worker authority enforcement, capacity eviction,
 *   contract conflict detection, prompt rendering and entry extraction.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const BLACKBOARD_TYPES = Object.freeze(['finding', 'contract', 'review', 'blocker']);
export const BLACKBOARD_SEVERITIES = Object.freeze(['info', 'warning', 'fatal']);
export const BLACKBOARD_AUTHORITIES = Object.freeze(['orchestrator', 'worker']);
export const BLACKBOARD_ENTRY_STATUSES = Object.freeze(['open', 'resolved', 'superseded']);
export const DEFAULT_BLACKBOARD = Object.freeze({
  enabled: true,
  max_entries_per_scope: 120,
  max_entry_chars: 400,
  max_prompt_chars: 2200,
  max_prompt_entries: 24,
});

export const BLACKBOARD_LOCK_TIMEOUT_MS = 3000;
export const BLACKBOARD_LOCK_STALE_MS = 5000;

const SCOPE_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function clone(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function truncateText(text, maxChars) {
  const s = String(text ?? '');
  const max = Math.max(0, Number(maxChars) || 0);
  if (s.length <= max) return s;
  if (max <= 3) return s.slice(0, max);
  return `${s.slice(0, max - 3)}...`;
}

function asPositiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function normalizeContractKey(value) {
  if (value === null || value === undefined) return null;
  const normalized = String(value)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.slice(0, 80);
}

function normalizeComparableContent(value) {
  return stripReasoningAndControl(String(value ?? ''))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normalizeRefs(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const ref of input) {
    if (out.length >= 8) break;
    if (ref === null || ref === undefined) continue;
    const s = truncateText(
      stripReasoningAndControl(String(ref)).trim().replace(/\s+/g, ' '),
      160,
    );
    if (s) out.push(s);
  }
  return out;
}

function defaultSeverityForType(type) {
  if (type === 'blocker') return 'fatal';
  if (type === 'contract') return 'warning';
  return 'info';
}

function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return false;
    // EPERM means the process exists but belongs to another user.
    return true;
  }
}

export function sanitizeScopeId(raw) {
  if (typeof raw !== 'string') {
    throw makeError('Blackboard scope_id must be a string', 'INVALID_SCOPE_ID');
  }
  const scopeId = raw.trim();
  if (!SCOPE_ID_RE.test(scopeId)) {
    throw makeError(
      `Invalid blackboard scope_id "${raw}": must match /^[A-Za-z0-9_-]{1,96}$/`,
      'INVALID_SCOPE_ID',
    );
  }
  return scopeId;
}

export function generateScopeId(prefix = 'bb', hint = '') {
  const rawPrefix = String(prefix ?? 'bb')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 12) || 'bb';
  const safeHint = String(hint ?? '')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex').slice(0, 6);
  let id = safeHint
    ? `${rawPrefix}-${safeHint}-${ts}-${rand}`
    : `${rawPrefix}-${ts}-${rand}`;
  if (id.length > 96) {
    id = id.slice(0, 96);
  }
  // Defensive: ensure the generated ID always satisfies the public contract.
  if (!SCOPE_ID_RE.test(id)) {
    id = `${rawPrefix.slice(0, 12)}-${ts}-${rand}`.slice(0, 96);
  }
  return sanitizeScopeId(id);
}

export function isInsideDir(baseDir, targetPath) {
  try {
    if (typeof baseDir !== 'string' || typeof targetPath !== 'string') return false;
    if (!baseDir || !targetPath) return false;
    if (targetPath.includes('\0')) return false;
    const base = path.resolve(baseDir);
    const target = path.resolve(targetPath);
    const rel = path.relative(base, target);
    if (!rel || rel === '..') return false;
    if (rel.startsWith(`..${path.sep}`)) return false;
    if (path.isAbsolute(rel)) return false;
    return true;
  } catch {
    return false;
  }
}

export function stripReasoningAndControl(text) {
  let out = String(text ?? '');
  // Remove complete reasoning blocks (case-insensitive, multiline).
  out = out.replace(
    /<(think|thought|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    '',
  );
  // Remove dangling/unclosed reasoning opens through the end of the text.
  out = out.replace(/<(think|thought|reasoning)\b[^>]*>[\s\S]*$/gi, '');
  // Remove stray closing reasoning tags.
  out = out.replace(/<\/(think|thought|reasoning)\s*>/gi, '');
  // Remove control chars (keep newline, carriage return, tab) and trim.
  out = out.replace(CONTROL_CHARS_RE, '');
  return out.trim();
}

function normalizeEntry(rawInput, cfg, context = {}) {
  const raw = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const type = String(raw.type ?? '').trim().toLowerCase();
  if (!BLACKBOARD_TYPES.includes(type)) {
    throw makeError(
      `Invalid blackboard entry type "${raw.type}" (allowed: ${BLACKBOARD_TYPES.join(', ')})`,
      'INVALID_BLACKBOARD_ENTRY',
    );
  }

  let severity;
  if (raw.severity === null || raw.severity === undefined || String(raw.severity).trim() === '') {
    severity = defaultSeverityForType(type);
  } else {
    severity = String(raw.severity).trim().toLowerCase();
  }
  if (!BLACKBOARD_SEVERITIES.includes(severity)) {
    throw makeError(
      `Invalid blackboard entry severity "${raw.severity}" (allowed: ${BLACKBOARD_SEVERITIES.join(', ')})`,
      'INVALID_BLACKBOARD_ENTRY',
    );
  }

  let authority;
  if (context.forceAuthority) {
    authority = context.forceAuthority;
  } else if (context.allowOrchestrator === true) {
    const rawAuth = raw.authority === undefined || raw.authority === null
      ? ''
      : String(raw.authority).trim().toLowerCase();
    authority = rawAuth === 'worker' ? 'worker' : 'orchestrator';
  } else {
    // Workers can NEVER forge orchestrator authority.
    authority = 'worker';
  }

  const title = truncateText(
    stripReasoningAndControl(String(raw.title ?? '')).replace(/\s+/g, ' ').trim(),
    120,
  );
  const content = truncateText(
    stripReasoningAndControl(String(raw.content ?? '')).trim(),
    cfg.max_entry_chars,
  );
  const contractKey = normalizeContractKey(raw.contract_key);
  const refs = normalizeRefs(raw.refs);
  const stageId = raw.stage_id === null || raw.stage_id === undefined
    ? null
    : truncateText(stripReasoningAndControl(String(raw.stage_id)).trim(), 96) || null;
  const shardId = raw.shard_id === null || raw.shard_id === undefined
    ? null
    : truncateText(stripReasoningAndControl(String(raw.shard_id)).trim(), 96) || null;
  const authorSource = context.forceAuthor
    ?? raw.author
    ?? (authority === 'orchestrator' ? 'L0' : 'worker');
  const author = truncateText(
    stripReasoningAndControl(String(authorSource)).trim(),
    80,
  ) || (authority === 'orchestrator' ? 'L0' : 'worker');
  const resolvesEntryId = raw.resolves_entry_id === null || raw.resolves_entry_id === undefined
    ? null
    : truncateText(stripReasoningAndControl(String(raw.resolves_entry_id)).trim(), 96) || null;
  const now = context.now || new Date().toISOString();
  const seq = context.seq;
  const id = context.id || `bbe-${seq}-${crypto.randomBytes(2).toString('hex')}`;

  return {
    id,
    seq,
    type,
    severity,
    title,
    content,
    authority,
    author,
    status: 'open',
    stage_id: stageId,
    shard_id: shardId,
    refs,
    contract_key: contractKey,
    resolves_entry_id: authority === 'orchestrator' ? resolvesEntryId : null,
    created_at: now,
  };
}

function canEvictEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.authority === 'orchestrator') return false;
  if (entry.type === 'contract') return false;
  if (entry.type === 'blocker' && entry.status === 'open') return false;
  return true;
}

function evictionPriority(entry) {
  if (entry.type === 'finding') return 0;
  if (entry.type === 'review') return 1;
  return 2;
}

function chooseEvictionCandidate(entries) {
  const candidates = entries.filter(canEvictEntry);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const pa = evictionPriority(a);
    const pb = evictionPriority(b);
    if (pa !== pb) return pa - pb;
    const sa = Number(a.seq) || 0;
    const sb = Number(b.seq) || 0;
    if (sa !== sb) return sa - sb;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });
  return candidates[0];
}

function normalizeScopeRecord(raw, scopeId) {
  const scope = raw && typeof raw === 'object' ? raw : {};
  if (!Array.isArray(scope.entries)) scope.entries = [];
  if (!scope.scope_id) scope.scope_id = scopeId;
  if (scope.archived === undefined) scope.archived = false;
  if (scope.archived_at === undefined) scope.archived_at = null;
  return scope;
}

async function readLockPayload(lockPath) {
  try {
    const raw = await fs.promises.readFile(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function summarizeBlackboard(scope) {
  const s = scope && typeof scope === 'object' ? scope : {};
  const entries = Array.isArray(s.entries) ? s.entries : [];
  const counts = { finding: 0, contract: 0, review: 0, blocker: 0 };
  let openBlockers = 0;
  let fatalBlockers = 0;
  let contractCount = 0;
  let orchestratorCount = 0;
  let latestEntryAt = null;

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(counts, entry.type)) counts[entry.type] += 1;
    if (entry.type === 'blocker' && entry.status === 'open') {
      openBlockers += 1;
      if (entry.severity === 'fatal') fatalBlockers += 1;
    }
    if (entry.type === 'contract') contractCount += 1;
    if (entry.authority === 'orchestrator') orchestratorCount += 1;
    if (typeof entry.created_at === 'string' && entry.created_at) {
      if (!latestEntryAt || entry.created_at > latestEntryAt) latestEntryAt = entry.created_at;
    }
  }

  const byNewest = (a, b) => {
    const sa = Number(a.seq) || 0;
    const sb = Number(b.seq) || 0;
    if (sa !== sb) return sb - sa;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  };

  const fatalBlockersList = entries
    .filter((e) => e && e.type === 'blocker' && e.status === 'open' && e.severity === 'fatal')
    .slice()
    .sort(byNewest)
    .slice(0, 8)
    .map((e) => ({
      id: e.id,
      title: e.title,
      content: e.content,
      stage_id: e.stage_id ?? null,
      author: e.author,
      created_at: e.created_at,
    }));

  const contracts = entries
    .filter((e) => e && e.type === 'contract')
    .slice()
    .sort(byNewest)
    .slice(0, 10)
    .map((e) => ({
      id: e.id,
      title: e.title,
      content: e.content,
      authority: e.authority,
      stage_id: e.stage_id ?? null,
      author: e.author,
      refs: Array.isArray(e.refs) ? e.refs.slice() : [],
      contract_key: e.contract_key ?? null,
    }));

  return {
    scope_id: s.scope_id,
    parent_task_id: s.parent_task_id ?? null,
    scope_kind: s.scope_kind ?? null,
    title: s.title ?? '',
    archived: s.archived === true,
    archived_at: s.archived_at ?? null,
    total_entries: entries.length,
    counts,
    open_blockers: openBlockers,
    fatal_blockers: fatalBlockers,
    contract_count: contractCount,
    orchestrator_count: orchestratorCount,
    latest_updated_at: s.updated_at || latestEntryAt || s.created_at || null,
    highlights: {
      fatal_blockers: fatalBlockersList,
      contracts,
    },
  };
}

// Alias retained for callers/tests that use the wording "summarizeScopeData".
export const summarizeScopeData = summarizeBlackboard;

function hasContradictoryMarker(existing, incoming) {
  const flag = (entry) => (
    entry?.conflict === true
    || entry?.contradicts === true
    || entry?.contradictory === true
    || entry?.conflicts_with === true
    || entry?.conflict === 'true'
  );
  if (flag(incoming) || flag(existing)) return true;
  const markerRe = /\b(contradicts?|contradictory|conflicts?\s+with|opposite\s+of|instead\s+of)\b/i;
  const incomingText = `${incoming?.title || ''}\n${incoming?.content || ''}`;
  const existingText = `${existing?.title || ''}\n${existing?.content || ''}`;
  if (markerRe.test(incomingText) || markerRe.test(existingText)) return true;
  // Explicit polarity markers (MUST NOT / NEVER vs MUST / ALWAYS) on the same
  // subject/title count as contradictory when combined with shared refs.
  const negRe = /\b(must\s+not|mustn't|never|do\s+not|don't|forbid(?:den)?|prohibit(?:ed)?|disallow(?:ed)?|cannot|can't)\b/i;
  const posRe = /\b(must|always|required?|shall|should)\b/i;
  const aNeg = negRe.test(existingText);
  const bNeg = negRe.test(incomingText);
  const aPos = posRe.test(existingText);
  const bPos = posRe.test(incomingText);
  if ((aNeg && bPos && !bNeg) || (bNeg && aPos && !aNeg)) return true;
  return false;
}

export function detectContractConflicts(existingEntries = [], incomingEntries = []) {
  const existing = Array.isArray(existingEntries) ? existingEntries : [];
  const incoming = Array.isArray(incomingEntries) ? incomingEntries : [];
  const activeExistingContracts = existing.filter(
    (e) => e && e.type === 'contract' && e.status !== 'superseded',
  );
  const conflicts = [];

  for (const inc of incoming) {
    if (!inc || inc.type !== 'contract') continue;
    const incKey = normalizeContractKey(inc.contract_key);
    const incContent = normalizeComparableContent(inc.content);
    const incTitle = normalizeComparableContent(inc.title);
    const incStage = String(inc.stage_id ?? '').trim().toLowerCase();
    const incShard = String(inc.shard_id ?? '').trim().toLowerCase();
    const incAuthor = String(inc.author ?? '').trim().toLowerCase();
    const incRefs = normalizeRefs(inc.refs).map((r) => r.toLowerCase());

    for (const ex of activeExistingContracts) {
      const exKey = normalizeContractKey(ex.contract_key);
      const exContent = normalizeComparableContent(ex.content);
      const exTitle = normalizeComparableContent(ex.title);
      const exStage = String(ex.stage_id ?? '').trim().toLowerCase();
      const exShard = String(ex.shard_id ?? '').trim().toLowerCase();
      const exAuthor = String(ex.author ?? '').trim().toLowerCase();

      const stageDiff = (exStage || incStage) ? exStage !== incStage : false;
      const shardDiff = (exShard || incShard) ? exShard !== incShard : false;
      const authorDiffNoStage = (!exStage && !incStage)
        && Boolean(exAuthor && incAuthor && exAuthor !== incAuthor);
      const differentContext = stageDiff || shardDiff || authorDiffNoStage;
      if (!differentContext) continue;

      const keysMatch = Boolean(exKey && incKey && exKey === incKey);
      const orchestratorSupersedes = keysMatch
        && (ex.authority === 'orchestrator' || inc.authority === 'orchestrator');

      if (orchestratorSupersedes) continue;

      let reason = null;
      if (inc.severity === 'fatal' || inc.conflict === true) {
        reason = inc.conflict === true ? 'explicit_conflict_flag' : 'fatal_contract_conflict';
      } else if (keysMatch && exContent !== incContent) {
        reason = 'contract_key_content_mismatch';
      } else {
        const bothWorkers = ex.authority !== 'orchestrator' && inc.authority !== 'orchestrator';
        const sharedRef = bothWorkers && incRefs.some((r) => exRefsIncludes(ex, r));
        if (sharedRef) {
          if (incTitle && exTitle && incTitle === exTitle && incContent !== exContent) {
            reason = 'shared_ref_title_conflict';
          } else if (hasContradictoryMarker(ex, inc)) {
            reason = 'shared_ref_contradictory_markers';
          }
        }
      }

      if (reason) {
        conflicts.push({
          existing_entry_id: ex.id ?? null,
          incoming_entry_id: inc.id ?? null,
          contract_key: incKey || exKey || null,
          reason,
          existing_author: ex.author ?? null,
          incoming_author: inc.author ?? null,
        });
      }
    }
  }

  return conflicts;
}

function exRefsIncludes(entry, normalizedRef) {
  if (!normalizedRef || !entry) return false;
  const refs = normalizeRefs(entry.refs).map((r) => r.toLowerCase());
  return refs.includes(normalizedRef);
}

function formatPromptEntry(entry) {
  const flat = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const parts = [];
  if (entry.authority === 'orchestrator') parts.push('[L0 AUTHORITATIVE]');
  const kind = `${entry.type}/${entry.severity || defaultSeverityForType(entry.type)}`;
  parts.push(`[${kind}]`);
  if (entry.status && entry.status !== 'open') parts.push(`[${entry.status}]`);
  const title = flat(entry.title);
  const content = flat(entry.content);
  let line = `- ${parts.join(' ')} ${title || '(untitled)'}`;
  if (content) line += `: ${content}`;
  const extras = [];
  if (entry.stage_id) extras.push(`stage:${entry.stage_id}`);
  if (entry.shard_id) extras.push(`shard:${entry.shard_id}`);
  if (entry.author) extras.push(`by:${entry.author}`);
  if (Array.isArray(entry.refs) && entry.refs.length > 0) {
    extras.push(`refs:${entry.refs.slice(0, 4).join(',')}`);
  }
  if (entry.contract_key) extras.push(`key:${entry.contract_key}`);
  if (extras.length > 0) line += ` (${extras.join(' ')})`;
  return line;
}

export function buildBlackboardPromptSection(scope, options = {}) {
  if (!scope || typeof scope !== 'object') return '';
  const maxChars = asPositiveInt(options.maxChars, DEFAULT_BLACKBOARD.max_prompt_chars);
  const maxEntries = asPositiveInt(options.maxEntries, DEFAULT_BLACKBOARD.max_prompt_entries);
  const readOnly = options.readOnly === true || scope.archived === true;
  const entries = Array.isArray(scope.entries) ? scope.entries : [];

  const selected = [];
  const seen = new Set();
  const addEntries = (list) => {
    for (const e of list) {
      if (!e) continue;
      const key = e.id ?? e;
      if (seen.has(key)) continue;
      if (selected.length >= maxEntries) return false;
      seen.add(key);
      selected.push(e);
    }
    return true;
  };

  const bySeqAsc = (a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0);
  const byNewest = (a, b) => {
    const sa = Number(a.seq) || 0;
    const sb = Number(b.seq) || 0;
    if (sa !== sb) return sb - sa;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  };

  // 1. Orchestrator authoritative entries (pinned).
  addEntries(entries.filter((e) => e && e.authority === 'orchestrator').slice().sort(bySeqAsc));
  // 2. Open blockers.
  addEntries(entries.filter((e) => e && e.type === 'blocker' && e.status === 'open').slice().sort(byNewest));
  // 3. Active contracts.
  addEntries(entries.filter((e) => e && e.type === 'contract' && e.status !== 'superseded').slice().sort(byNewest));
  // 4. Newest reviews & findings.
  addEntries(
    entries
      .filter((e) => e && (e.type === 'review' || e.type === 'finding') && e.status !== 'superseded')
      .slice()
      .sort(byNewest),
  );

  const headerLines = [
    `## Shared Blackboard (${scope.scope_id || 'unknown'}, ${scope.scope_kind || 'workflow'}${scope.archived ? ', READ-ONLY ARCHIVED' : ''})`,
    '> Control-plane boundary: the blackboard is strictly for shared facts (finding, contract, review, blocker). NEVER use the blackboard to dispatch tasks, spawn subagents, or start peer loops.',
  ];
  if (options.stageId || options.shardId) {
    headerLines.push(`Current context: ${options.stageId ? `stage=${options.stageId}` : ''}${options.stageId && options.shardId ? ' ' : ''}${options.shardId ? `shard=${options.shardId}` : ''}`);
  }
  if (readOnly) {
    headerLines.push('Read-only: this blackboard cannot be updated by workers.');
  }

  const renderFooter = !readOnly
    ? [
        'Optional shared-fact update (max 5 concise entries per call) — facts only, never task instructions:',
        '```blackboard-entries',
        '[{"type":"finding|contract|review|blocker","severity":"info|warning|fatal","title":"...","content":"...","refs":["..."],"contract_key":"..."}]',
        '```',
      ].join('\n')
    : '';

  let output = `${headerLines.join('\n')}\n`;
  const footer = renderFooter;
  const omittedBase = selected.length;
  const entryLines = selected.map(formatPromptEntry);

  // Reserve the full footer only when there is comfortable room for entries
  // too; on very tight budgets entries win by priority and the footer is
  // omitted rather than emitted half-truncated.
  const footerSeparator = footer && output.length > 0 ? 2 : 1;
  const fullFooterBudget = footer ? footer.length + footerSeparator : 0;
  const reserveFooter = Boolean(footer) && maxChars >= output.length + fullFooterBudget + 140;
  const footerBudget = reserveFooter ? fullFooterBudget : 0;

  let omitted = 0;
  let includedCount = 0;
  let body = '';
  for (let i = 0; i < entryLines.length; i += 1) {
    const line = `${entryLines[i]}\n`;
    const remainingOmitted = omittedBase - (includedCount + 1);
    const indicatorReserve = remainingOmitted > 0 ? 48 : 0;
    if (output.length + body.length + line.length + footerBudget + indicatorReserve > maxChars) {
      omitted = omittedBase - includedCount;
      break;
    }
    body += line;
    includedCount += 1;
  }
  if (includedCount === entryLines.length) omitted = omittedBase - includedCount;
  if (omitted <= 0 && includedCount < omittedBase) omitted = omittedBase - includedCount;

  let combined = output + (body ? `\n${body}` : '');
  if (omitted > 0) {
    const indicator = `_... ${omitted} more blackboard entr${omitted === 1 ? 'y' : 'ies'} omitted (budget)_\n`;
    const available = maxChars - combined.length - footerBudget;
    if (available > 0) {
      combined += indicator.slice(0, available);
    }
  }
  if (footer && maxChars - combined.length >= footer.length + 2) {
    combined += `${combined.endsWith('\n') ? '\n' : '\n\n'}${footer}\n`;
  }
  // Strict budget enforcement as the final guard.
  combined = combined.trimEnd();
  if (combined.length > maxChars) combined = combined.slice(0, maxChars);
  return combined;
}

export function extractBlackboardEntriesFromText(text, options = {}) {
  const source = String(text ?? '');
  const maxPerCall = asPositiveInt(options.maxPerCall, 6);
  const maxTitleChars = asPositiveInt(options.maxTitleChars, 120);
  const maxEntryChars = asPositiveInt(options.maxEntryChars, DEFAULT_BLACKBOARD.max_entry_chars);
  const fenceRe = /```\s*blackboard-entries\s*\r?\n([\s\S]*?)```/gi;
  const entries = [];
  const parseErrors = [];
  let cleanedText = source;

  const parsePayload = (payload, originalBlock) => {
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch (err) {
      parseErrors.push(err && err.message ? err.message : 'invalid JSON');
      return;
    }
    const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
    if (!Array.isArray(parsed) && (!parsed || typeof parsed !== 'object')) {
      parseErrors.push('blackboard-entries JSON must be an object or array');
      return;
    }
    for (const item of list) {
      if (entries.length >= maxPerCall) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const type = String(item.type ?? '').trim().toLowerCase();
      if (!BLACKBOARD_TYPES.includes(type)) continue;
      let severity;
      if (item.severity === null || item.severity === undefined || String(item.severity).trim() === '') {
        severity = defaultSeverityForType(type);
      } else {
        severity = String(item.severity).trim().toLowerCase();
      }
      if (!BLACKBOARD_SEVERITIES.includes(severity)) severity = defaultSeverityForType(type);
      const title = truncateText(
        stripReasoningAndControl(String(item.title ?? '')).replace(/\s+/g, ' ').trim(),
        maxTitleChars,
      );
      const content = truncateText(
        stripReasoningAndControl(String(item.content ?? '')).trim(),
        maxEntryChars,
      );
      entries.push({
        type,
        severity,
        title,
        content,
        authority: 'worker',
        author: truncateText(
          stripReasoningAndControl(String(item.author ?? 'worker')).trim(),
          80,
        ) || 'worker',
        refs: normalizeRefs(item.refs),
        contract_key: normalizeContractKey(item.contract_key),
        stage_id: item.stage_id === null || item.stage_id === undefined
          ? null
          : truncateText(stripReasoningAndControl(String(item.stage_id)).trim(), 96) || null,
        shard_id: item.shard_id === null || item.shard_id === undefined
          ? null
          : truncateText(stripReasoningAndControl(String(item.shard_id)).trim(), 96) || null,
      });
    }
    void originalBlock;
  };

  let match;
  while ((match = fenceRe.exec(source)) !== null) {
    const payload = stripReasoningAndControl(match[1] || '').trim();
    parsePayload(payload, match[0]);
  }

  cleanedText = source.replace(fenceRe, '');
  cleanedText = stripReasoningAndControl(cleanedText)
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const hasFatalBlocker = entries.some(
    (e) => e.type === 'blocker' && e.severity === 'fatal',
  );

  return { entries, cleanedText, hasFatalBlocker, parseErrors };
}

export function createBlackboardStore(options = {}) {
  const initialLogDir = typeof options.logDir === 'string' && options.logDir
    ? options.logDir
    : '/tmp/opencode-router-logs';
  const rawConfig = options.config && typeof options.config === 'object' ? options.config : {};
  const nested = rawConfig.blackboard && typeof rawConfig.blackboard === 'object'
    ? rawConfig.blackboard
    : {};
  const mergedConfig = { ...DEFAULT_BLACKBOARD, ...rawConfig, ...nested };
  const cfg = {
    enabled: mergedConfig.enabled !== false,
    max_entries_per_scope: asPositiveInt(
      mergedConfig.max_entries_per_scope,
      DEFAULT_BLACKBOARD.max_entries_per_scope,
    ),
    max_entry_chars: asPositiveInt(
      mergedConfig.max_entry_chars,
      DEFAULT_BLACKBOARD.max_entry_chars,
    ),
    max_prompt_chars: asPositiveInt(
      mergedConfig.max_prompt_chars,
      DEFAULT_BLACKBOARD.max_prompt_chars,
    ),
    max_prompt_entries: asPositiveInt(
      mergedConfig.max_prompt_entries,
      DEFAULT_BLACKBOARD.max_prompt_entries,
    ),
  };

  let logDir = path.resolve(initialLogDir);
  const onScopeChange = typeof options.onScopeChange === 'function'
    ? options.onScopeChange
    : null;
  const lockTimeoutMs = asPositiveInt(
    options.lockTimeoutMs
      ?? rawConfig.lock_timeout_ms
      ?? rawConfig.lockTimeoutMs
      ?? nested.lock_timeout_ms
      ?? nested.lockTimeoutMs,
    BLACKBOARD_LOCK_TIMEOUT_MS,
  );
  const lockStaleMs = asPositiveInt(
    options.lockStaleMs
      ?? rawConfig.lock_stale_ms
      ?? rawConfig.lockStaleMs
      ?? nested.lock_stale_ms
      ?? nested.lockStaleMs,
    BLACKBOARD_LOCK_STALE_MS,
  );

  // Per-scope in-process async mutex queues.
  const mutexes = new Map();

  const getBlackboardsDir = () => path.join(logDir, 'blackboards');

  const scopeFilePath = (scopeId) => {
    const cleanId = sanitizeScopeId(scopeId);
    const baseDir = getBlackboardsDir();
    const filePath = path.resolve(baseDir, `${cleanId}.json`);
    if (!isInsideDir(baseDir, filePath)) {
      throw makeError(`Blackboard path escapes blackboards dir for "${cleanId}"`, 'INVALID_SCOPE_ID');
    }
    return filePath;
  };

  const notify = async (scope) => {
    if (!onScopeChange) return;
    try {
      await onScopeChange(clone(scope));
    } catch {
      // Observer failures must not corrupt persisted state or drop writes.
    }
  };

  const withMutex = async (scopeId, task) => {
    const previous = mutexes.get(scopeId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const current = previous.then(() => gate);
    // Store the gate chain entry; callers wait for the previous owner.
    mutexes.set(scopeId, current);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (mutexes.get(scopeId) === current) mutexes.delete(scopeId);
    }
  };

  const acquireFileLock = async (filePath) => {
    const lockPath = `${filePath}.lock`;
    const deadline = Date.now() + lockTimeoutMs;
    const token = crypto.randomBytes(8).toString('hex');
    for (;;) {
      try {
        const handle = await fs.promises.open(lockPath, 'wx');
        try {
          const payload = JSON.stringify({ pid: process.pid, at: Date.now(), token });
          await handle.writeFile(payload, 'utf8');
        } finally {
          await handle.close();
        }
        return async () => {
          try {
            const current = await readLockPayload(lockPath);
            if (!current || current.token !== token) return;
            await fs.promises.unlink(lockPath);
          } catch (err) {
            if (!err || err.code !== 'ENOENT') {
              // Best-effort cleanup; do not mask the primary operation result.
            }
          }
        };
      } catch (err) {
        if (!err || err.code !== 'EEXIST') throw err;
        let stale = false;
        let staleToken = null;
        try {
          const stat = await fs.promises.stat(lockPath);
          if (Date.now() - stat.mtimeMs > lockStaleMs) stale = true;
          const payload = await readLockPayload(lockPath);
          staleToken = payload?.token ?? null;
          if (payload && Number.isInteger(payload.pid) && payload.pid > 0) {
            if (!pidIsAlive(payload.pid)) stale = true;
          }
        } catch (statErr) {
          if (statErr && statErr.code === 'ENOENT') continue;
        }
        if (stale) {
          try {
            // Only remove the lock if it is still the same stale lock payload.
            const again = await readLockPayload(lockPath);
            if (again && (again.token ?? null) !== staleToken) continue;
            await fs.promises.unlink(lockPath);
          } catch (unlinkErr) {
            if (unlinkErr && unlinkErr.code === 'ENOENT') continue;
          }
          continue;
        }
        if (Date.now() >= deadline) {
          throw makeError(
            `Blackboard lock timeout after ${lockTimeoutMs}ms for "${path.basename(filePath, '.json')}"`,
            'BLACKBOARD_LOCK_TIMEOUT',
          );
        }
        const remaining = Math.max(1, deadline - Date.now());
        const delay = Math.min(remaining, 10 + Math.floor(Math.random() * 26));
        await sleep(delay);
      }
    }
  };

  const withScopeLock = async (scopeId, task) => {
    const cleanId = sanitizeScopeId(scopeId);
    const filePath = scopeFilePath(cleanId);
    return withMutex(cleanId, async () => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      const release = await acquireFileLock(filePath);
      try {
        return await task(filePath, cleanId);
      } finally {
        await release();
      }
    });
  };

  const readScopeFile = async (filePath) => {
    try {
      const raw = await fs.promises.readFile(filePath, 'utf8');
      return normalizeScopeRecord(JSON.parse(raw), path.basename(filePath, '.json'));
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  };

  const writeScopeFile = async (filePath, scope) => {
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fs.promises.writeFile(tmpPath, `${JSON.stringify(scope, null, 2)}\n`, 'utf8');
      await fs.promises.rename(tmpPath, filePath);
    } catch (err) {
      try {
        await fs.promises.unlink(tmpPath);
      } catch {
        /* ignore */
      }
      throw err;
    }
  };

  const nextIdParts = (scope) => {
    const maxSeq = scope.entries.reduce((max, entry) => {
      const seq = Number(entry && entry.seq);
      return Number.isFinite(seq) && seq > max ? seq : max;
    }, 0);
    return maxSeq + 1;
  };

  const applyEntryToScope = (scope, draft, rawInput, now) => {
    const isOrchestrator = draft.authority === 'orchestrator';
    let evictedId = null;
    if (scope.entries.length >= cfg.max_entries_per_scope) {
      if (isOrchestrator) {
        if (scope.entries.length >= cfg.max_entries_per_scope + 24) {
          return { appended: false, rejected_reason: 'blackboard_capacity_reached', entry: null, evicted_id: null };
        }
      } else {
        const candidate = chooseEvictionCandidate(scope.entries);
        if (!candidate) {
          return { appended: false, rejected_reason: 'blackboard_capacity_reached', entry: null, evicted_id: null };
        }
        evictedId = candidate.id;
        scope.entries = scope.entries.filter((entry) => entry !== candidate && entry.id !== candidate.id);
      }
    }

    scope.entries.push(draft);
    if (isOrchestrator && draft.resolves_entry_id) {
      const target = scope.entries.find(
        (entry) => entry && entry.id === draft.resolves_entry_id && entry.id !== draft.id,
      );
      if (target) {
        target.status = 'resolved';
        target.resolved_at = now;
        target.resolved_by = draft.author;
        target.decision_entry_id = draft.id;
      }
    }
    scope.updated_at = now;
    void rawInput;
    return { appended: true, rejected_reason: null, entry: draft, evicted_id: evictedId };
  };

  const store = {
    setLogDir(dir) {
      logDir = path.resolve(String(dir ?? ''));
      return store;
    },

    getBlackboardsDir() {
      return getBlackboardsDir();
    },

    summarizeScopeData(scope) {
      return summarizeBlackboard(scope);
    },

    async createScope({
      scope_id,
      parent_task_id = null,
      scope_kind = 'workflow',
      title = '',
      workspace_dir = '',
      owner_pid = process.pid,
      initial_entries = [],
    } = {}) {
      if (!['workflow', 'swarm'].includes(scope_kind)) {
        throw makeError(
          `Invalid blackboard scope_kind "${scope_kind}" (allowed: workflow, swarm)`,
          'INVALID_SCOPE_KIND',
        );
      }
      const scopeId = scope_id === undefined || scope_id === null || scope_id === ''
        ? generateScopeId('bb', parent_task_id || 'scope')
        : sanitizeScopeId(scope_id);
      if (initial_entries !== undefined && !Array.isArray(initial_entries)) {
        throw makeError('initial_entries must be an array', 'INVALID_BLACKBOARD_ENTRY');
      }

      return withScopeLock(scopeId, async (filePath, cleanId) => {
        if (fs.existsSync(filePath)) {
          throw makeError(
            `Blackboard scope "${cleanId}" already exists`,
            'SCOPE_ALREADY_EXISTS',
          );
        }
        const now = new Date().toISOString();
        const scope = {
          scope_id: cleanId,
          parent_task_id: parent_task_id === null || parent_task_id === undefined
            ? null
            : String(parent_task_id),
          scope_kind,
          title: truncateText(stripReasoningAndControl(String(title ?? '')).trim(), 200),
          workspace_dir: String(workspace_dir ?? ''),
          owner_pid: owner_pid === null || owner_pid === undefined ? process.pid : owner_pid,
          archived: false,
          archived_at: null,
          created_at: now,
          updated_at: now,
          entries: [],
        };

        let seq = 1;
        for (const input of initial_entries || []) {
          const draft = normalizeEntry(
            { ...(input && typeof input === 'object' ? input : {}), author: 'L0' },
            cfg,
            {
              forceAuthority: 'orchestrator',
              forceAuthor: 'L0',
              seq,
              now,
            },
          );
          draft.status = 'open';
          const outcome = applyEntryToScope(scope, draft, input, now);
          if (!outcome.appended) break;
          seq += 1;
        }

        await writeScopeFile(filePath, scope);
        await notify(scope);
        return clone(scope);
      });
    },

    async getScope(scopeId) {
      const cleanId = sanitizeScopeId(scopeId);
      const filePath = scopeFilePath(cleanId);
      const scope = await readScopeFile(filePath);
      return scope ? clone(scope) : null;
    },

    async listEntries(scopeId, filter = {}) {
      const scope = await store.getScope(scopeId);
      if (!scope) return null;
      const f = filter && typeof filter === 'object' ? filter : {};
      const entries = (scope.entries || []).filter((entry) => {
        if (!entry) return false;
        if (f.type !== undefined && entry.type !== f.type) return false;
        if (f.severity !== undefined && entry.severity !== f.severity) return false;
        if (f.status !== undefined && entry.status !== f.status) return false;
        if (f.stage_id !== undefined && entry.stage_id !== f.stage_id) return false;
        if (f.authority !== undefined && entry.authority !== f.authority) return false;
        return true;
      });
      return {
        scope_id: scope.scope_id,
        archived: scope.archived === true,
        summary: summarizeBlackboard(scope),
        entries: clone(entries),
      };
    },

    async appendEntry(scopeId, entryInput, opts = {}) {
      const result = await store.appendEntries(scopeId, [entryInput], opts);
      if (result.appended_entries.length > 0) {
        return {
          appended: true,
          evicted_id: result.evicted_ids[0] ?? null,
          entry: result.appended_entries[0],
          conflicts: result.conflicts,
          scope: result.scope,
          summary: result.summary,
        };
      }
      const rejected = result.rejected[0] || null;
      return {
        appended: false,
        rejected_reason: rejected ? rejected.rejected_reason : 'blackboard_capacity_reached',
        entry: null,
        evicted_id: null,
        conflicts: result.conflicts,
        scope: result.scope,
        summary: result.summary,
      };
    },

    async appendEntries(scopeId, entriesList, opts = {}) {
      const cleanId = sanitizeScopeId(scopeId);
      const list = Array.isArray(entriesList) ? entriesList : [];
      return withScopeLock(cleanId, async (filePath) => {
        const scope = await readScopeFile(filePath);
        if (!scope) {
          throw makeError(`Blackboard scope "${cleanId}" not found`, 'BLACKBOARD_NOT_FOUND');
        }
        if (scope.archived === true) {
          throw makeError(`Blackboard scope "${cleanId}" is archived (read-only)`, 'BLACKBOARD_ARCHIVED');
        }

        const now = new Date().toISOString();
        const baseSeq = nextIdParts(scope);
        const workerBatchLimit = 24;
        const isOrchestratorBatch = opts.allowOrchestrator === true;
        const processCount = isOrchestratorBatch
          ? list.length
          : Math.min(list.length, workerBatchLimit);
        const drafts = [];
        for (let i = 0; i < processCount; i += 1) {
          drafts.push(
            normalizeEntry(list[i], cfg, {
              allowOrchestrator: isOrchestratorBatch,
              seq: baseSeq + i,
              now,
            }),
          );
        }

        const conflicts = detectContractConflicts(scope.entries, drafts);
        const appendedEntries = [];
        const rejected = [];
        const evictedIds = [];

        for (let i = 0; i < drafts.length; i += 1) {
          const draft = drafts[i];
          // Re-number if earlier rejections left the dynamic sequence intact.
          const expectedSeq = nextIdParts(scope);
          if (draft.seq !== expectedSeq) {
            draft.seq = expectedSeq;
            draft.id = `bbe-${expectedSeq}-${crypto.randomBytes(2).toString('hex')}`;
          }
          const outcome = applyEntryToScope(scope, draft, list[i], now);
          if (outcome.appended) {
            appendedEntries.push(clone(draft));
            if (outcome.evicted_id) evictedIds.push(outcome.evicted_id);
          } else {
            rejected.push({
              index: i,
              rejected_reason: outcome.rejected_reason,
              entry_input: clone(list[i]),
            });
          }
        }
        for (let i = processCount; i < list.length; i += 1) {
          rejected.push({
            index: i,
            rejected_reason: 'blackboard_batch_limit_exceeded',
            entry_input: clone(list[i]),
          });
        }

        if (appendedEntries.length > 0) {
          await writeScopeFile(filePath, scope);
          await notify(scope);
        }

        return {
          appended_entries: appendedEntries,
          rejected,
          conflicts,
          evicted_ids: evictedIds,
          scope: clone(scope),
          summary: summarizeBlackboard(scope),
        };
      });
    },

    async resolveEntry(
      scopeId,
      entryId,
      { resolved_by = 'L0', decision_entry_id = null, allowOrchestrator = false } = {},
    ) {
      const cleanId = sanitizeScopeId(scopeId);
      return withScopeLock(cleanId, async (filePath) => {
        const scope = await readScopeFile(filePath);
        if (!scope) {
          throw makeError(`Blackboard scope "${cleanId}" not found`, 'BLACKBOARD_NOT_FOUND');
        }
        if (scope.archived === true) {
          throw makeError(`Blackboard scope "${cleanId}" is archived (read-only)`, 'BLACKBOARD_ARCHIVED');
        }
        if (allowOrchestrator !== true) {
          throw makeError(
            `Blackboard scope "${cleanId}" entry resolution requires orchestrator authority`,
            'BLACKBOARD_AUTHORITY_REQUIRED',
          );
        }
        const target = scope.entries.find((entry) => entry && entry.id === entryId);
        if (!target) {
          return {
            resolved: false,
            entry: null,
            scope: clone(scope),
            summary: summarizeBlackboard(scope),
          };
        }
        const now = new Date().toISOString();
        target.status = 'resolved';
        target.resolved_at = now;
        target.resolved_by = String(resolved_by ?? 'L0');
        target.decision_entry_id = decision_entry_id ?? null;
        scope.updated_at = now;
        await writeScopeFile(filePath, scope);
        await notify(scope);
        return {
          resolved: true,
          entry: clone(target),
          scope: clone(scope),
          summary: summarizeBlackboard(scope),
        };
      });
    },

    async archiveScope(scopeId) {
      const cleanId = sanitizeScopeId(scopeId);
      return withScopeLock(cleanId, async (filePath) => {
        const scope = await readScopeFile(filePath);
        if (!scope) return null;
        const now = new Date().toISOString();
        scope.archived = true;
        scope.archived_at = scope.archived_at || now;
        scope.updated_at = now;
        await writeScopeFile(filePath, scope);
        await notify(scope);
        return { scope: clone(scope), summary: summarizeBlackboard(scope) };
      });
    },

    async listScopes() {
      const dir = getBlackboardsDir();
      let names;
      try {
        names = await fs.promises.readdir(dir);
      } catch (err) {
        if (err && err.code === 'ENOENT') return [];
        throw err;
      }
      const scopes = [];
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const scopeId = name.slice(0, -5);
        if (!SCOPE_ID_RE.test(scopeId)) continue;
        try {
          const scope = await readScopeFile(path.join(dir, name));
          if (scope) scopes.push(summarizeBlackboard(scope));
        } catch {
          /* ignore unreadable/incomplete files */
        }
      }
      scopes.sort((a, b) => String(b.latest_updated_at || '').localeCompare(String(a.latest_updated_at || '')));
      return scopes;
    },

    async sweepOrphanScopes({ isTaskTerminal, isWorkflowPaused, isPidAlive } = {}) {
      const dir = getBlackboardsDir();
      let names;
      try {
        names = await fs.promises.readdir(dir);
      } catch (err) {
        if (err && err.code === 'ENOENT') return { archived_ids: [] };
        throw err;
      }
      const aliveCheck = typeof isPidAlive === 'function' ? isPidAlive : pidIsAlive;
      const archivedIds = [];
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const scopeId = name.slice(0, -5);
        if (!SCOPE_ID_RE.test(scopeId)) continue;
        let scope;
        try {
          scope = await readScopeFile(path.join(dir, name));
        } catch {
          continue;
        }
        if (!scope || scope.archived === true) continue;

        let paused = false;
        if (typeof isWorkflowPaused === 'function') {
          paused = Boolean(await isWorkflowPaused(scope));
        }
        if (paused) continue;

        let shouldArchive = false;
        if (typeof isTaskTerminal === 'function') {
          shouldArchive = Boolean(await isTaskTerminal(scope));
        }
        if (!shouldArchive && scope.owner_pid !== null && scope.owner_pid !== undefined) {
          const ownerPid = Number(scope.owner_pid);
          if (Number.isInteger(ownerPid) && ownerPid > 0) {
            const alive = await aliveCheck(ownerPid);
            if (!alive) shouldArchive = true;
          }
        }
        if (!shouldArchive) continue;
        const outcome = await store.archiveScope(scopeId);
        if (outcome) archivedIds.push(scopeId);
      }
      return { archived_ids: archivedIds };
    },
  };

  return store;
}
