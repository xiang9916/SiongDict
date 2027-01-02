/**
 * Declarative multi-stage workflow runner for the hierarchical coding router.
 *
 * Zero-dependency ES module:
 * - Validates workflow plans (DAG deps, parallel write safety, rework targets).
 * - Executes stages through injected routerFns with isolated blackboard scopes.
 * - Persists pause/resume checkpoints atomically under <logDir>/workflows/.
 * - Supports bounded parallel branches, controlled rework loops and cancellation.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  BLACKBOARD_TYPES,
  DEFAULT_BLACKBOARD,
  sanitizeScopeId,
  generateScopeId,
  isInsideDir,
  stripReasoningAndControl,
  summarizeBlackboard,
  detectContractConflicts,
  buildBlackboardPromptSection,
  extractBlackboardEntriesFromText,
  createBlackboardStore,
} from './router_blackboard.mjs';

export const DEFAULT_WORKFLOW = Object.freeze({
  max_stages: 16,
  max_parallel_per_stage: 4,
  max_total_reworks: 3,
  default_verify_fix_rounds: 2,
  default_review_rework_rounds: 1,
  max_stage_summary_chars: 600,
  max_final_summary_chars: 2400,
});

export const WORKFLOW_STAGE_KINDS = Object.freeze([
  'explore',
  'implement',
  'verify',
  'review',
  'swarm',
  'parallel',
]);

const WORKFLOW_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;
const STAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_LOG_DIR = '/tmp/opencode-router-logs';

const DEFAULT_CONCURRENCY = Object.freeze({
  max_parallel_tasks: 4,
  max_parallel_writes: 2,
});

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function clone(value) {
  if (value === undefined) return undefined;
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch {
    /* fall through */
  }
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

function asNonNegativeInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeWorkflowConfig(cfg = {}) {
  const raw = cfg && typeof cfg === 'object' ? cfg : {};
  const nested = raw.workflow && typeof raw.workflow === 'object' && !Array.isArray(raw.workflow)
    ? raw.workflow
    : null;
  const source = nested ? { ...raw, ...nested } : raw;
  return {
    max_stages: asPositiveInt(source.max_stages, DEFAULT_WORKFLOW.max_stages),
    max_parallel_per_stage: asPositiveInt(
      source.max_parallel_per_stage,
      DEFAULT_WORKFLOW.max_parallel_per_stage,
    ),
    max_total_reworks: asNonNegativeInt(
      source.max_total_reworks,
      DEFAULT_WORKFLOW.max_total_reworks,
    ),
    default_verify_fix_rounds: asNonNegativeInt(
      source.default_verify_fix_rounds,
      DEFAULT_WORKFLOW.default_verify_fix_rounds,
    ),
    default_review_rework_rounds: asNonNegativeInt(
      source.default_review_rework_rounds,
      DEFAULT_WORKFLOW.default_review_rework_rounds,
    ),
    max_stage_summary_chars: asPositiveInt(
      source.max_stage_summary_chars,
      DEFAULT_WORKFLOW.max_stage_summary_chars,
    ),
    max_final_summary_chars: asPositiveInt(
      source.max_final_summary_chars,
      DEFAULT_WORKFLOW.max_final_summary_chars,
    ),
  };
}

function normalizeBlackboardConfig(cfg = {}) {
  const raw = cfg && typeof cfg === 'object' ? cfg : {};
  const nested = raw.blackboard && typeof raw.blackboard === 'object' && !Array.isArray(raw.blackboard)
    ? raw.blackboard
    : {};
  const merged = { ...DEFAULT_BLACKBOARD, ...raw, ...nested };
  return {
    enabled: merged.enabled !== false,
    max_entries_per_scope: asPositiveInt(
      merged.max_entries_per_scope,
      DEFAULT_BLACKBOARD.max_entries_per_scope,
    ),
    max_entry_chars: asPositiveInt(merged.max_entry_chars, DEFAULT_BLACKBOARD.max_entry_chars),
    max_prompt_chars: asPositiveInt(merged.max_prompt_chars, DEFAULT_BLACKBOARD.max_prompt_chars),
    max_prompt_entries: asPositiveInt(
      merged.max_prompt_entries,
      DEFAULT_BLACKBOARD.max_prompt_entries,
    ),
  };
}

function normalizeConcurrencyConfig(cfg = {}) {
  const raw = cfg && typeof cfg === 'object' ? cfg : {};
  const nested = raw.concurrency && typeof raw.concurrency === 'object' && !Array.isArray(raw.concurrency)
    ? raw.concurrency
    : raw;
  return {
    ...(nested && typeof nested === 'object' ? nested : {}),
    max_parallel_tasks: asPositiveInt(
      nested?.max_parallel_tasks,
      DEFAULT_CONCURRENCY.max_parallel_tasks,
    ),
    max_parallel_writes: asPositiveInt(
      nested?.max_parallel_writes,
      DEFAULT_CONCURRENCY.max_parallel_writes,
    ),
  };
}

export function sanitizeWorkflowId(raw) {
  if (typeof raw !== 'string') {
    throw makeError('workflow_id must be a string', 'INVALID_WORKFLOW_ID');
  }
  const id = raw.trim();
  if (!WORKFLOW_ID_RE.test(id)) {
    throw makeError(
      `Invalid workflow_id "${raw}": must match /^[A-Za-z0-9_-]{1,96}$/`,
      'INVALID_WORKFLOW_ID',
    );
  }
  return id;
}

export function getWorkflowCheckpointPath(logDir, workflowId) {
  const id = sanitizeWorkflowId(workflowId);
  const base = path.resolve(String(logDir || DEFAULT_LOG_DIR), 'workflows');
  const filePath = path.resolve(base, `${id}.json`);
  if (!isInsideDir(base, filePath)) {
    throw makeError(
      `Workflow checkpoint path escapes workflows dir for "${id}"`,
      'INVALID_WORKFLOW_ID',
    );
  }
  return filePath;
}

export function saveWorkflowCheckpoint(logDir, checkpoint) {
  if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) {
    throw makeError('checkpoint must be an object', 'INVALID_WORKFLOW_PLAN');
  }
  const filePath = getWorkflowCheckpointPath(logDir, checkpoint.workflow_id);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(checkpoint, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
  return filePath;
}

export function loadWorkflowCheckpoint(logDir, workflowId) {
  const filePath = getWorkflowCheckpointPath(logDir, workflowId);
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw makeError(`Workflow checkpoint "${workflowId}" not found`, 'WORKFLOW_NOT_FOUND');
    }
    throw err;
  }
}

const WORKFLOW_LOCK_STALE_MS = 30000;

function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return false;
    return true;
  }
}

async function readWorkflowLockPayload(lockPath) {
  try {
    const raw = await fs.promises.readFile(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function acquireWorkflowLock(lockPath, { code = 'WORKFLOW_ALREADY_RUNNING', message } = {}) {
  const token = crypto.randomBytes(8).toString('hex');
  await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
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
          const current = await readWorkflowLockPayload(lockPath);
          if (!current || current.token !== token) return;
          await fs.promises.unlink(lockPath);
        } catch (err) {
          if (err && err.code === 'ENOENT') return;
        }
      };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      let stale = false;
      let staleToken = null;
      try {
        const payload = await readWorkflowLockPayload(lockPath);
        staleToken = payload?.token ?? null;
        if (payload && Number.isInteger(payload.pid) && payload.pid > 0) {
          stale = !pidIsAlive(payload.pid);
        } else {
          const stat = await fs.promises.stat(lockPath);
          stale = Date.now() - stat.mtimeMs > WORKFLOW_LOCK_STALE_MS;
        }
      } catch (readErr) {
        if (readErr && readErr.code === 'ENOENT') continue;
      }
      if (stale) {
        try {
          const again = await readWorkflowLockPayload(lockPath);
          if (again && (again.token ?? null) !== staleToken) continue;
          await fs.promises.unlink(lockPath);
        } catch (unlinkErr) {
          if (unlinkErr && unlinkErr.code === 'ENOENT') continue;
        }
        continue;
      }
      throw makeError(
        message || `Workflow execution lock is already held: ${path.basename(lockPath)}`,
        code,
      );
    }
  }
}

function parseExplicitMaxTotalReworks(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(20, Math.floor(n)));
}

function applyStageOverridesToPlan(rawStages, overrides) {
  const stages = clone(Array.isArray(rawStages) ? rawStages : []);
  const findStage = (id) => {
    for (const stage of stages) {
      if (!stage || typeof stage !== 'object') continue;
      if (stage.id === id) return stage;
      if (Array.isArray(stage.branches)) {
        for (const branch of stage.branches) {
          if (branch && typeof branch === 'object' && branch.id === id) return branch;
        }
      }
    }
    return null;
  };
  const structuralKeys = ['id', 'kind', 'depends_on', 'branches', 'rework_target'];
  const entries =
    overrides && typeof overrides === 'object' && !Array.isArray(overrides)
      ? Object.entries(overrides)
      : [];
  for (const [id, rawOverride] of entries) {
    if (!rawOverride || typeof rawOverride !== 'object' || Array.isArray(rawOverride)) continue;
    const stage = findStage(id);
    if (!stage) continue;
    for (const key of structuralKeys) {
      if (Object.prototype.hasOwnProperty.call(rawOverride, key)) {
        throw makeError(
          `Stage override for "${id}" cannot modify structural field "${key}"`,
          'INVALID_STAGE_OVERRIDE',
        );
      }
    }
    if (Object.prototype.hasOwnProperty.call(rawOverride, 'skip')) {
      if (typeof rawOverride.skip !== 'boolean') {
        throw makeError(`Stage override skip for "${id}" must be a boolean`, 'INVALID_STAGE_OVERRIDE');
      }
      stage.skip = rawOverride.skip;
    }
    if (Object.prototype.hasOwnProperty.call(rawOverride, 'spec_append')) {
      if (typeof rawOverride.spec_append !== 'string') {
        throw makeError(
          `Stage override spec_append for "${id}" must be a string`,
          'INVALID_STAGE_OVERRIDE',
        );
      }
      stage.spec_append = rawOverride.spec_append;
    }
    if (Object.prototype.hasOwnProperty.call(rawOverride, 'max_reworks')) {
      const n = Number(rawOverride.max_reworks);
      if (!Number.isFinite(n)) {
        throw makeError(
          `Stage override max_reworks for "${id}" must be a finite number`,
          'INVALID_STAGE_OVERRIDE',
        );
      }
      stage.max_reworks = Math.max(0, Math.min(20, Math.floor(n)));
    }
    if (Object.prototype.hasOwnProperty.call(rawOverride, 'input')) {
      const inputOverride = rawOverride.input;
      if (!inputOverride || typeof inputOverride !== 'object' || Array.isArray(inputOverride)) {
        throw makeError(
          `Stage override input for "${id}" must be a plain object`,
          'INVALID_STAGE_OVERRIDE',
        );
      }
      const baseInput =
        stage.input && typeof stage.input === 'object' && !Array.isArray(stage.input)
          ? clone(stage.input)
          : {};
      stage.input = { ...baseInput, ...clone(inputOverride) };
    }
    if (Object.prototype.hasOwnProperty.call(rawOverride, 'allowed_files')) {
      if (!Array.isArray(rawOverride.allowed_files)) {
        throw makeError(
          `Stage override allowed_files for "${id}" must be an array`,
          'INVALID_STAGE_OVERRIDE',
        );
      }
      stage.allowed_files = rawOverride.allowed_files.map((v) => String(v));
    }
  }
  return stages;
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (item === null || item === undefined) continue;
    const s = String(item).trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function normalizeAllowedPath(value) {
  let s = String(value ?? '').trim().replace(/\\/g, '/');
  if (!s) return '';
  try {
    s = path.posix.normalize(s);
  } catch {
    /* keep raw */
  }
  while (s.startsWith('./')) s = s.slice(2);
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

function allowedPathsOverlap(a, b) {
  const na = normalizeAllowedPath(a);
  const nb = normalizeAllowedPath(b);
  if (!na || !nb) return false;
  const stripGlob = (p) => {
    const idx = p.search(/[*?[\]{}]/);
    return idx >= 0 ? p.slice(0, idx).replace(/\/+$/, '') : p;
  };
  const ga = stripGlob(na);
  const gb = stripGlob(nb);
  if (ga && gb) {
    if (ga === gb) return true;
    if (ga.startsWith(`${gb}/`) || gb.startsWith(`${ga}/`)) return true;
    // One literal path falls under the other's glob prefix.
    if (na !== ga && na.startsWith(gb ? `${gb}/` : '')) return true;
    if (nb !== gb && nb.startsWith(ga ? `${ga}/` : '')) return true;
  }
  if (na === nb) return true;
  if (na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`)) return true;
  return false;
}

function validateStageId(id, label) {
  if (typeof id !== 'string' || !STAGE_ID_RE.test(id.trim())) {
    throw makeError(
      `Invalid ${label} id "${id}": must match /^[A-Za-z0-9_-]{1,64}$/`,
      'INVALID_WORKFLOW_PLAN',
    );
  }
  return id.trim();
}

export function validateWorkflowPlan(input, cfg = {}) {
  const wfConfig = normalizeWorkflowConfig(cfg);
  const rawInput = input && typeof input === 'object' ? input : {};
  const rawStages = Array.isArray(rawInput.stages) ? rawInput.stages : [];
  if (rawStages.length === 0) {
    throw makeError('Workflow plan requires a non-empty stages array', 'INVALID_WORKFLOW_PLAN');
  }

  const rawBbCfg = cfg && typeof cfg === 'object' ? cfg : {};
  const bbConfig = normalizeBlackboardConfig(rawBbCfg);
  const concurrencyConfig = normalizeConcurrencyConfig(rawBbCfg);
  const configSnapshot = {
    workflow: { ...wfConfig },
    blackboard: { ...bbConfig },
    concurrency: { ...concurrencyConfig },
  };

  const allIds = new Set();
  const topStages = [];
  let totalExecutableStages = 0;

  // Pass 1: structural normalization and unique ID collection.
  for (let i = 0; i < rawStages.length; i += 1) {
    const rawStage = rawStages[i];
    if (!rawStage || typeof rawStage !== 'object' || Array.isArray(rawStage)) {
      throw makeError(`Stage at index ${i} must be an object`, 'INVALID_WORKFLOW_PLAN');
    }
    const id = validateStageId(rawStage.id, 'stage');
    if (allIds.has(id)) {
      throw makeError(`Duplicate stage id "${id}"`, 'INVALID_WORKFLOW_PLAN');
    }
    allIds.add(id);
    const kind = String(rawStage.kind ?? '').trim();
    if (!WORKFLOW_STAGE_KINDS.includes(kind)) {
      throw makeError(
        `Invalid kind "${rawStage.kind}" for stage "${id}" (allowed: ${WORKFLOW_STAGE_KINDS.join(', ')})`,
        'INVALID_WORKFLOW_PLAN',
      );
    }

    const stage = { ...rawStage, id, kind };
    if (rawStage.depends_on !== undefined) {
      stage._explicitDependsOn = clone(rawStage.depends_on);
    }
    if (rawStage.allowed_files !== undefined) {
      if (!Array.isArray(rawStage.allowed_files)) {
        throw makeError(
          `allowed_files for stage "${id}" must be an array`,
          'INVALID_WORKFLOW_PLAN',
        );
      }
      stage.allowed_files = normalizeStringList(rawStage.allowed_files);
    }

    if (kind === 'parallel') {
      const rawBranches = Array.isArray(rawStage.branches) ? rawStage.branches : [];
      if (rawBranches.length === 0) {
        throw makeError(
          `Parallel stage "${id}" requires a non-empty branches array`,
          'INVALID_WORKFLOW_PLAN',
        );
      }
      if (rawBranches.length > wfConfig.max_parallel_per_stage) {
        throw makeError(
          `Parallel stage "${id}" has ${rawBranches.length} branches (max ${wfConfig.max_parallel_per_stage})`,
          'INVALID_WORKFLOW_PLAN',
        );
      }
      const branches = [];
      for (let b = 0; b < rawBranches.length; b += 1) {
        const rawBranch = rawBranches[b];
        if (!rawBranch || typeof rawBranch !== 'object' || Array.isArray(rawBranch)) {
          throw makeError(
            `Branch at index ${b} of stage "${id}" must be an object`,
            'INVALID_WORKFLOW_PLAN',
          );
        }
        const branchId = validateStageId(rawBranch.id, 'branch');
        if (allIds.has(branchId)) {
          throw makeError(`Duplicate stage/branch id "${branchId}"`, 'INVALID_WORKFLOW_PLAN');
        }
        allIds.add(branchId);
        const branchKind = String(rawBranch.kind ?? '').trim();
        if (!WORKFLOW_STAGE_KINDS.includes(branchKind) || branchKind === 'parallel') {
          throw makeError(
            `Invalid branch kind "${rawBranch.kind}" for branch "${branchId}" (nested parallel is not allowed)`,
            'INVALID_WORKFLOW_PLAN',
          );
        }
        const branch = { ...rawBranch, id: branchId, kind: branchKind, _parentParallelId: id };
        if (rawBranch.depends_on !== undefined) {
          branch._explicitDependsOn = clone(rawBranch.depends_on);
        }
        if (rawBranch.allowed_files !== undefined) {
          if (!Array.isArray(rawBranch.allowed_files)) {
            throw makeError(
              `allowed_files for branch "${branchId}" must be an array`,
              'INVALID_WORKFLOW_PLAN',
            );
          }
          branch.allowed_files = normalizeStringList(rawBranch.allowed_files);
        }
        branches.push(branch);
        totalExecutableStages += 1;
      }
      stage.branches = branches;
      topStages.push(stage);
    } else {
      delete stage.branches;
      topStages.push(stage);
      totalExecutableStages += 1;
    }
  }

  if (totalExecutableStages > wfConfig.max_stages) {
    throw makeError(
      `Workflow has ${totalExecutableStages} executable stages (max ${wfConfig.max_stages})`,
      'INVALID_WORKFLOW_PLAN',
    );
  }

  const topIndexById = new Map();
  topStages.forEach((s, idx) => topIndexById.set(s.id, idx));

  const normalizeDepends = (rawDeps, fallback, ownerLabel) => {
    if (rawDeps === undefined) return fallback;
    if (!Array.isArray(rawDeps)) {
      throw makeError(
        `depends_on for ${ownerLabel} must be an array`,
        'INVALID_WORKFLOW_PLAN',
      );
    }
    const deps = [];
    for (const dep of rawDeps) {
      if (typeof dep !== 'string' || !dep.trim()) {
        throw makeError(
          `Invalid depends_on entry for ${ownerLabel}`,
          'INVALID_WORKFLOW_PLAN',
        );
      }
      const d = dep.trim();
      if (!allIds.has(d)) {
        throw makeError(
          `Unknown depends_on "${d}" for ${ownerLabel}`,
          'INVALID_WORKFLOW_PLAN',
        );
      }
      if (!deps.includes(d)) deps.push(d);
    }
    return deps;
  };

  // Node ordering metadata for rework_target validation (top stages + branches).
  const nodeMetaById = new Map();
  let nodeSeq = 0;
  for (const stage of topStages) {
    if (stage.kind === 'parallel') {
      for (const branch of stage.branches) {
        nodeMetaById.set(branch.id, { kind: branch.kind, seq: nodeSeq });
        nodeSeq += 1;
      }
    }
    nodeMetaById.set(stage.id, { kind: stage.kind, seq: nodeSeq });
    nodeSeq += 1;
  }

  // Pass 2: dependencies, rework targets, parallel write safety.
  const allNodes = [];
  for (let i = 0; i < topStages.length; i += 1) {
    const stage = topStages[i];
    const fallback = i === 0 ? [] : [topStages[i - 1].id];
    stage.depends_on = normalizeDepends(
      stage._explicitDependsOn,
      fallback,
      `stage "${stage.id}"`,
    );

    if (stage.rework_target !== undefined && stage.rework_target !== null && stage.rework_target !== '') {
      const targetId = String(stage.rework_target).trim();
      const targetMeta = nodeMetaById.get(targetId);
      const currentMeta = nodeMetaById.get(stage.id);
      if (
        !targetMeta
        || !currentMeta
        || targetMeta.seq >= currentMeta.seq
        || targetMeta.kind !== 'implement'
      ) {
        throw makeError(
          `rework_target "${stage.rework_target}" for stage "${stage.id}" must reference an earlier implement stage`,
          'INVALID_WORKFLOW_PLAN',
        );
      }
      stage.rework_target = targetId;
    } else if (stage.rework_target !== undefined) {
      delete stage.rework_target;
    }

    if (stage.kind === 'parallel') {
      const implementBranches = stage.branches.filter((b) => b.kind === 'implement');
      if (implementBranches.length >= 2) {
        for (const branch of implementBranches) {
          if (!Array.isArray(branch.allowed_files) || branch.allowed_files.length === 0) {
            throw makeError(
              `Parallel implement branch "${branch.id}" in stage "${stage.id}" requires non-empty allowed_files`,
              'INVALID_WORKFLOW_PLAN',
            );
          }
        }
        for (let a = 0; a < implementBranches.length; a += 1) {
          for (let b = a + 1; b < implementBranches.length; b += 1) {
            const branchA = implementBranches[a];
            const branchB = implementBranches[b];
            for (const pathA of branchA.allowed_files) {
              for (const pathB of branchB.allowed_files) {
                if (allowedPathsOverlap(pathA, pathB)) {
                  throw makeError(
                    `Overlapping allowed_files between parallel implement branches "${branchA.id}" ("${pathA}") and "${branchB.id}" ("${pathB}")`,
                    'OVERLAPPING_ALLOWED_FILES',
                  );
                }
              }
            }
          }
        }
      }
      for (let b = 0; b < stage.branches.length; b += 1) {
        const branch = stage.branches[b];
        branch.depends_on = normalizeDepends(
          branch._explicitDependsOn,
          [],
          `branch "${branch.id}"`,
        );
        if (branch.depends_on.includes(stage.id)) {
          throw makeError(
            `Branch "${branch.id}" cannot depend on its parent parallel stage "${stage.id}"`,
            'INVALID_WORKFLOW_PLAN',
          );
        }
        if (
          branch.rework_target !== undefined
          && branch.rework_target !== null
          && branch.rework_target !== ''
        ) {
          const targetId = String(branch.rework_target).trim();
          const targetMeta = nodeMetaById.get(targetId);
          const currentMeta = nodeMetaById.get(branch.id);
          if (
            !targetMeta
            || !currentMeta
            || targetMeta.seq >= currentMeta.seq
            || targetMeta.kind !== 'implement'
          ) {
            throw makeError(
              `rework_target "${branch.rework_target}" for branch "${branch.id}" must reference an earlier implement stage`,
              'INVALID_WORKFLOW_PLAN',
            );
          }
          branch.rework_target = targetId;
        } else if (branch.rework_target !== undefined) {
          delete branch.rework_target;
        }
        allNodes.push(branch);
      }
    }
    allNodes.push(stage);
  }

  // DAG cycle detection over top-level stages and branches.
  const nodeById = new Map();
  for (const stage of topStages) {
    nodeById.set(stage.id, {
      deps: stage.depends_on,
      children: stage.kind === 'parallel' ? stage.branches : [],
    });
    if (stage.kind === 'parallel') {
      for (const branch of stage.branches) {
        nodeById.set(branch.id, {
          deps: branch.depends_on,
          inheritedDeps: stage.depends_on,
        });
      }
    }
  }
  const visitState = new Map();
  const visit = (id, stack) => {
    const st = visitState.get(id);
    if (st === 2) return;
    if (st === 1) {
      throw makeError(
        `Workflow dependency cycle detected involving "${id}": ${[...stack, id].join(' -> ')}`,
        'WORKFLOW_CYCLE',
      );
    }
    visitState.set(id, 1);
    const node = nodeById.get(id);
    const deps = node
      ? [...(node.inheritedDeps || []), ...(node.deps || [])]
      : [];
    for (const dep of deps) {
      if (!nodeById.has(dep)) continue;
      visit(dep, [...stack, id]);
    }
    visitState.set(id, 2);
  };
  for (const id of nodeById.keys()) {
    if (!visitState.has(id)) visit(id, []);
  }

  // Validate initial blackboard entries.
  if (rawInput.initial_blackboard !== undefined && !Array.isArray(rawInput.initial_blackboard)) {
    throw makeError('initial_blackboard must be an array', 'INVALID_WORKFLOW_PLAN');
  }
  for (const entry of rawInput.initial_blackboard || []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw makeError('initial_blackboard entries must be objects', 'INVALID_WORKFLOW_PLAN');
    }
    const type = String(entry.type ?? '').trim().toLowerCase();
    if (!BLACKBOARD_TYPES.includes(type)) {
      throw makeError(
        `Invalid initial_blackboard entry type "${entry.type}" (allowed: ${BLACKBOARD_TYPES.join(', ')})`,
        'INVALID_WORKFLOW_PLAN',
      );
    }
  }

  // Strip internal validation markers.
  const cleanupStage = (stage) => {
    delete stage._explicitDependsOn;
    if (Array.isArray(stage.branches)) {
      for (const branch of stage.branches) {
        delete branch._explicitDependsOn;
        delete branch._parentParallelId;
      }
    }
    return stage;
  };
  for (const stage of topStages) cleanupStage(stage);

  const stageMap = {};
  for (const stage of topStages) {
    stageMap[stage.id] = stage;
    if (Array.isArray(stage.branches)) {
      for (const branch of stage.branches) stageMap[branch.id] = branch;
    }
  }

  return {
    stages: topStages,
    stageMap,
    totalExecutableStages,
    maxTotalReworks: wfConfig.max_total_reworks,
    configSnapshot,
  };
}

function normalizeBlockingIssues(raw) {
  const source = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of source) {
    if (out.length >= 20) break;
    if (item === null || item === undefined) continue;
    let text;
    if (typeof item === 'string') {
      text = item;
    } else if (typeof item === 'object') {
      text = item.issue ?? item.message ?? item.description ?? item.text ?? JSON.stringify(item);
    } else {
      text = String(item);
    }
    const cleaned = stripReasoningAndControl(String(text ?? '')).replace(/\s+/g, ' ').trim();
    if (cleaned) out.push(truncateText(cleaned, 300));
  }
  return out;
}

export function normalizeStageResult(kind, raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const rawStatus = r.status !== undefined && r.status !== null ? String(r.status) : null;
  const rawSummary = r.summary ?? r.cleanedText ?? r.text ?? r.message ?? r.error ?? '';
  let summary = stripReasoningAndControl(String(rawSummary ?? '')).trim();
  if (!summary && r.error) summary = stripReasoningAndControl(String(r.error)).trim();

  const modifiedFiles = normalizeStringList(
    Array.isArray(r.modified_files) ? r.modified_files : [],
  );
  const blockingIssues = normalizeBlockingIssues(
    r.blocking_issues ?? r.review?.blocking_issues ?? [],
  );
  const childTaskId = r.child_task_id ?? r.task_id ?? r.batch_id ?? r.taskId ?? null;
  const logPath = r.log_path ?? r.batch_log_path ?? null;
  const durationMs = Number.isFinite(Number(r.duration_ms)) ? Number(r.duration_ms) : null;
  const modelUsed = r.model_used ?? null;
  const error = r.error !== undefined && r.error !== null ? String(r.error) : null;

  let status = 'failed';
  let verifyPassed = null;
  let verdict = null;
  let reviewPlumbingError = false;

  if (kind === 'verify') {
    if (rawStatus === 'passed' || r.exit_code === 0) {
      status = 'ok';
      verifyPassed = true;
    } else {
      status = 'verify_failed';
      verifyPassed = false;
    }
  } else if (kind === 'implement') {
    if (rawStatus === 'ok') status = 'ok';
    else if (rawStatus === 'verify_failed') status = 'verify_failed';
    else if (rawStatus === 'partial') status = 'partial';
    else if (rawStatus === 'cancelled') status = 'cancelled';
    else if (rawStatus === 'timed_out') status = 'timed_out';
    else status = 'failed';

    if (r.verify_exit_code === 0) verifyPassed = true;
    else if (r.verify_exit_code !== null && r.verify_exit_code !== undefined) verifyPassed = false;
    else verifyPassed = null;

    if (r.review && r.review.status === 'ok' && r.review.parsed_json !== false) {
      const v = r.review.verdict ?? r.review.parsed?.verdict ?? null;
      verdict = v === null || v === undefined ? null : String(v).trim() || null;
    }
    if (blockingIssues.length === 0 && r.review) {
      const nested = normalizeBlockingIssues(r.review.blocking_issues);
      if (nested.length) blockingIssues.push(...nested.slice(0, 20 - blockingIssues.length));
    }
  } else if (kind === 'review') {
    if (rawStatus === 'ok' && r.parsed_json !== false) {
      status = 'ok';
      const v = r.verdict ?? r.parsed?.verdict ?? r.parsed_json?.verdict ?? null;
      verdict = v === null || v === undefined ? null : String(v).trim() || null;
      reviewPlumbingError = false;
    } else {
      verdict = null;
      reviewPlumbingError = true;
      if (rawStatus === 'cancelled') status = 'cancelled';
      else if (rawStatus === 'timed_out') status = 'timed_out';
      else status = 'failed';
    }
  } else if (kind === 'swarm') {
    if (rawStatus === 'ok') status = 'ok';
    else if (rawStatus === 'partial') status = 'partial';
    else if (rawStatus === 'error' || rawStatus === 'failed') status = 'failed';
    else if (rawStatus === 'cancelled') status = 'cancelled';
    else if (rawStatus === 'timed_out') status = 'timed_out';
    else status = 'failed';
  } else if (kind === 'explore') {
    if (rawStatus === 'ok') status = 'ok';
    else if (rawStatus === 'busy') status = 'busy';
    else if (rawStatus === 'timed_out') status = 'timed_out';
    else if (rawStatus === 'cancelled') status = 'cancelled';
    else status = 'failed';
  } else {
    status = rawStatus === 'ok' ? 'ok' : 'failed';
  }

  return {
    raw_status: rawStatus,
    status,
    verify_passed: verifyPassed,
    verdict,
    review_plumbing_error: reviewPlumbingError,
    summary,
    modified_files: modifiedFiles,
    blocking_issues: blockingIssues,
    model_used: modelUsed,
    log_path: logPath,
    duration_ms: durationMs,
    child_task_id: childTaskId,
    error,
    raw,
  };
}

function lookupStageResult(resultsMap, stageId) {
  if (!resultsMap) return null;
  if (resultsMap instanceof Map) return resultsMap.get(stageId) ?? null;
  if (typeof resultsMap === 'object') {
    return Object.prototype.hasOwnProperty.call(resultsMap, stageId)
      ? resultsMap[stageId]
      : null;
  }
  return null;
}

function matchesValue(actual, expected) {
  if (expected === undefined) return true;
  if (Array.isArray(expected)) {
    return expected.some((v) => matchesValue(actual, v));
  }
  if (typeof expected === 'boolean') return Boolean(actual) === expected;
  if (typeof actual === 'boolean') return actual === Boolean(expected);
  if (actual === null || actual === undefined) return false;
  return String(actual).trim().toLowerCase() === String(expected).trim().toLowerCase();
}

function evaluateStageCondition(cond, resultsMap) {
  const stageId = String(cond.stage);
  const result = lookupStageResult(resultsMap, stageId);
  if (!result) {
    return { matched: false, reason: `stage "${stageId}" has no result yet` };
  }
  if (cond.status !== undefined && !matchesValue(result.status, cond.status)) {
    return {
      matched: false,
      reason: `stage "${stageId}" status "${result.status}" did not match "${String(cond.status)}"`,
    };
  }
  if (cond.verdict !== undefined && !matchesValue(result.verdict, cond.verdict)) {
    return {
      matched: false,
      reason: `stage "${stageId}" verdict "${result.verdict}" did not match "${String(cond.verdict)}"`,
    };
  }
  if (cond.verify_passed !== undefined && !matchesValue(result.verify_passed, cond.verify_passed)) {
    return {
      matched: false,
      reason: `stage "${stageId}" verify_passed "${result.verify_passed}" did not match "${String(cond.verify_passed)}"`,
    };
  }
  return { matched: true, reason: null };
}

function evaluateBlackboardHas(condInput, blackboardScope) {
  const conditions = Array.isArray(condInput) ? condInput : [condInput];
  const entries = Array.isArray(blackboardScope?.entries) ? blackboardScope.entries : [];
  for (const rawCond of conditions) {
    const cond = typeof rawCond === 'string' ? { type: rawCond } : rawCond;
    if (!cond || typeof cond !== 'object' || Array.isArray(cond)) {
      return { matched: false, reason: 'invalid blackboard_has condition' };
    }
    const matched = entries.filter((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      if (cond.type !== undefined && !matchesValue(entry.type, cond.type)) return false;
      if (cond.severity !== undefined && !matchesValue(entry.severity, cond.severity)) return false;
      if (cond.status !== undefined && !matchesValue(entry.status, cond.status)) return false;
      if (cond.authority !== undefined && !matchesValue(entry.authority, cond.authority)) return false;
      if (cond.stage_id !== undefined && !matchesValue(entry.stage_id, cond.stage_id)) return false;
      return true;
    });
    const count = matched.length;
    const minCount =
      cond.min_count === undefined || cond.min_count === null
        ? 1
        : asNonNegativeInt(cond.min_count, 1);
    const maxCount =
      cond.max_count === undefined || cond.max_count === null
        ? null
        : asNonNegativeInt(cond.max_count, Number.MAX_SAFE_INTEGER);
    if (count < minCount) {
      return {
        matched: false,
        reason: `blackboard has ${count} matching entries (min_count ${minCount})`,
      };
    }
    if (maxCount !== null && count > maxCount) {
      return {
        matched: false,
        reason: `blackboard has ${count} matching entries (max_count ${maxCount})`,
      };
    }
  }
  return { matched: true, reason: null };
}

export function evaluateWhenCondition(when, normalizedResultsMap, blackboardScope) {
  const evaluate = (node, depth = 0) => {
    if (depth > 24) return { matched: false, reason: 'when condition nesting too deep' };
    if (node === undefined || node === null || node === true) {
      return { matched: true, reason: null };
    }
    if (node === false) return { matched: false, reason: 'when condition is false' };
    if (typeof node === 'string') {
      return evaluateStageCondition({ stage: node, status: 'ok' }, normalizedResultsMap);
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        const res = evaluate(child, depth + 1);
        if (!res.matched) return res;
      }
      return { matched: true, reason: null };
    }
    if (typeof node !== 'object') {
      return { matched: false, reason: 'unsupported when condition' };
    }

    if (Object.prototype.hasOwnProperty.call(node, 'all')) {
      const list = Array.isArray(node.all) ? node.all : [];
      for (const child of list) {
        const res = evaluate(child, depth + 1);
        if (!res.matched) return res;
      }
    }
    if (Object.prototype.hasOwnProperty.call(node, 'any')) {
      const list = Array.isArray(node.any) ? node.any : [];
      if (list.length === 0) return { matched: false, reason: 'empty any condition' };
      let firstFail = null;
      let anyMatched = false;
      for (const child of list) {
        const res = evaluate(child, depth + 1);
        if (res.matched) {
          anyMatched = true;
          break;
        }
        if (!firstFail) firstFail = res;
      }
      if (!anyMatched) {
        return { matched: false, reason: firstFail?.reason || 'no any condition matched' };
      }
    }
    if (Object.prototype.hasOwnProperty.call(node, 'not')) {
      const res = evaluate(node.not, depth + 1);
      if (res.matched) {
        return { matched: false, reason: 'not condition was matched' };
      }
    }
    if (Object.prototype.hasOwnProperty.call(node, 'stage')) {
      const res = evaluateStageCondition(node, normalizedResultsMap);
      if (!res.matched) return res;
    }
    if (Object.prototype.hasOwnProperty.call(node, 'blackboard_has')) {
      const res = evaluateBlackboardHas(node.blackboard_has, blackboardScope);
      if (!res.matched) return res;
    }
    if (
      !Object.prototype.hasOwnProperty.call(node, 'all')
      && !Object.prototype.hasOwnProperty.call(node, 'any')
      && !Object.prototype.hasOwnProperty.call(node, 'not')
      && !Object.prototype.hasOwnProperty.call(node, 'stage')
      && !Object.prototype.hasOwnProperty.call(node, 'blackboard_has')
    ) {
      return { matched: false, reason: 'unsupported when condition keys' };
    }
    return { matched: true, reason: null };
  };
  return evaluate(when, 0);
}

function makeStageState(stage) {
  return {
    id: stage.id,
    kind: stage.kind,
    status: 'pending',
    attempts: 0,
    reworks: 0,
    raw_status: null,
    verify_passed: null,
    verdict: null,
    review_plumbing_error: false,
    summary: null,
    modified_files: [],
    blocking_issues: [],
    model_used: null,
    log_path: null,
    duration_ms: null,
    child_task_id: null,
    error: null,
    pause_reason: null,
    skip_reason: null,
    started_at: null,
    finished_at: null,
  };
}

function compactStageState(state) {
  return {
    id: state.id,
    kind: state.kind,
    state: state.status,
    status: state.status,
    attempts: Number(state.attempts) || 0,
    reworks: Number(state.reworks) || 0,
    raw_status: state.raw_status ?? null,
    verify_passed: state.verify_passed ?? null,
    verdict: state.verdict ?? null,
    review_plumbing_error: Boolean(state.review_plumbing_error),
    summary: state.summary ?? null,
    modified_files: Array.isArray(state.modified_files) ? [...state.modified_files] : [],
    blocking_issues: Array.isArray(state.blocking_issues) ? [...state.blocking_issues] : [],
    model_used: state.model_used ?? null,
    log_path: state.log_path ?? null,
    duration_ms: state.duration_ms ?? null,
    child_task_id: state.child_task_id ?? null,
    error: state.error ?? null,
    pause_reason: state.pause_reason ?? null,
    skip_reason: state.skip_reason ?? null,
    started_at: state.started_at ?? null,
    finished_at: state.finished_at ?? null,
  };
}

function mergeUniqueStrings(a, b) {
  const out = [];
  for (const v of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function collectStageIdsInOrder(stages) {
  const ids = [];
  for (const stage of stages) {
    ids.push(stage.id);
    if (stage.kind === 'parallel' && Array.isArray(stage.branches)) {
      for (const branch of stage.branches) ids.push(branch.id);
    }
  }
  return ids;
}

export async function executeWorkflow({
  input = {},
  cfg = {},
  routerFns = {},
  blackboardStore: providedBlackboardStore,
  stateStore = null,
  taskId: argTaskId = null,
  signal = null,
  onProgress = null,
  logDir = DEFAULT_LOG_DIR,
} = {}) {
  const startedMs = Date.now();
  const rawInput = input && typeof input === 'object' ? input : {};
  const rawCfg = cfg && typeof cfg === 'object' ? cfg : {};
  const resume = rawInput.resume === true;
  const logDirResolved = logDir || DEFAULT_LOG_DIR;

  const currentWfConfig = normalizeWorkflowConfig(rawCfg);
  const currentBbConfig = normalizeBlackboardConfig(rawCfg);
  const currentConcurrency = normalizeConcurrencyConfig(rawCfg);

  let configSnapshot = {
    workflow: { ...currentWfConfig },
    blackboard: { ...currentBbConfig },
    concurrency: { ...currentConcurrency },
  };
  let wfConfig = currentWfConfig;
  let bbConfig = currentBbConfig;
  let concurrencyConfig = currentConcurrency;

  const blackboardStore =
    providedBlackboardStore
    || createBlackboardStore({
      logDir,
      config: { blackboard: currentBbConfig },
    });

  let workflowId;
  let taskId;
  let title = String(rawInput.title ?? rawInput.goal ?? '').trim();
  let workspaceDir = String(rawInput.workspace_dir ?? '').trim();
  let blackboardId = null;
  let blackboardArchived = false;
  let stages = [];
  let stageMap = {};
  let maxTotalReworks = currentWfConfig.max_total_reworks;
  let checkpoint = null;
  let checkpointCreatedAt = nowIso();
  let loadedCheckpointStagesState = null;
  let resumePausedIds = new Set();
  let checkpointPath = null;
  let runLockRelease = null;
  let preferPaid = false;
  let appliedOverrides = null;
  let resumeRetryPausedStages = true;

  // -----------------------------------------------------------------------
  // Phase 1: new plan validation OR resume checkpoint loading.
  // -----------------------------------------------------------------------
  if (resume) {
    if (typeof rawInput.workflow_id !== 'string' || !rawInput.workflow_id.trim()) {
      throw makeError('resume requires workflow_id', 'INVALID_WORKFLOW_PLAN');
    }
    workflowId = sanitizeWorkflowId(rawInput.workflow_id);
    checkpointPath = getWorkflowCheckpointPath(logDirResolved, workflowId);
    const claimLockPath = `${checkpointPath}.lock`;
    const runLockPath = `${checkpointPath}.run.lock`;
    let claimRelease = null;
    let transitionedCheckpoint = false;
    try {
      // Per-workflow atomic claim lock rejects concurrent resumes immediately.
      claimRelease = await acquireWorkflowLock(claimLockPath, {
        code: 'WORKFLOW_ALREADY_RUNNING',
        message: `Workflow "${workflowId}" already has a resume in progress`,
      });
      runLockRelease = await acquireWorkflowLock(runLockPath, {
        code: 'WORKFLOW_ALREADY_RUNNING',
        message: `Workflow "${workflowId}" is already running`,
      });
      checkpoint = loadWorkflowCheckpoint(logDirResolved, workflowId);
      if (!checkpoint) {
        throw makeError(`Workflow checkpoint "${workflowId}" not found`, 'WORKFLOW_NOT_FOUND');
      }
      if (checkpoint.status === 'running') {
        throw makeError(
          `Workflow "${workflowId}" is already running`,
          'WORKFLOW_ALREADY_RUNNING',
        );
      }
      if (checkpoint.status !== 'paused_for_orchestrator') {
        throw makeError(
          `Workflow "${workflowId}" is not paused (status: ${checkpoint.status})`,
          'WORKFLOW_NOT_PAUSED',
        );
      }
      // Immediately transition and persist status under the claim lock.
      checkpoint.status = 'running';
      checkpoint.updated_at = nowIso();
      saveWorkflowCheckpoint(logDirResolved, checkpoint);
      transitionedCheckpoint = true;

      if (checkpoint.config_snapshot && typeof checkpoint.config_snapshot === 'object') {
        configSnapshot = {
          workflow: {
            ...normalizeWorkflowConfig({ workflow: checkpoint.config_snapshot.workflow || {} }),
          },
          blackboard: {
            ...normalizeBlackboardConfig({ blackboard: checkpoint.config_snapshot.blackboard || {} }),
          },
          concurrency: {
            ...normalizeConcurrencyConfig({ concurrency: checkpoint.config_snapshot.concurrency || {} }),
          },
        };
        wfConfig = configSnapshot.workflow;
        bbConfig = configSnapshot.blackboard;
        concurrencyConfig = configSnapshot.concurrency;
      } else {
        configSnapshot = {
          workflow: { ...currentWfConfig },
          blackboard: { ...currentBbConfig },
          concurrency: { ...currentConcurrency },
        };
        wfConfig = configSnapshot.workflow;
        bbConfig = configSnapshot.blackboard;
        concurrencyConfig = configSnapshot.concurrency;
      }

      const explicitMax = parseExplicitMaxTotalReworks(rawInput.max_total_reworks);
      if (explicitMax !== null) {
        configSnapshot.workflow = { ...configSnapshot.workflow, max_total_reworks: explicitMax };
        wfConfig = configSnapshot.workflow;
      }

      if (typeof rawInput.prefer_paid === 'boolean') {
        preferPaid = rawInput.prefer_paid;
      } else {
        preferPaid = checkpoint.prefer_paid === true;
      }
      resumeRetryPausedStages = rawInput.retry_paused_stages !== false;

      const checkpointOverrides =
        checkpoint.stage_overrides
        && typeof checkpoint.stage_overrides === 'object'
        && !Array.isArray(checkpoint.stage_overrides)
          ? checkpoint.stage_overrides
          : {};
      const inputOverrides =
        rawInput.stage_overrides
        && typeof rawInput.stage_overrides === 'object'
        && !Array.isArray(rawInput.stage_overrides)
          ? rawInput.stage_overrides
          : {};
      appliedOverrides = {
        ...clone(checkpointOverrides),
        ...clone(inputOverrides),
      };
      const overriddenStages = applyStageOverridesToPlan(checkpoint.stages, appliedOverrides);
      const validated = validateWorkflowPlan(
        { stages: overriddenStages, initial_blackboard: [] },
        { workflow: wfConfig, blackboard: bbConfig, concurrency: concurrencyConfig },
      );
      stages = validated.stages;
      stageMap = validated.stageMap;
      maxTotalReworks = validated.maxTotalReworks;
      configSnapshot = validated.configSnapshot;
      wfConfig = configSnapshot.workflow;
      bbConfig = configSnapshot.blackboard;
      concurrencyConfig = configSnapshot.concurrency;
      blackboardId = sanitizeScopeId(checkpoint.blackboard_id);
      taskId = checkpoint.task_id || rawInput.task_id || argTaskId || workflowId;
      title = checkpoint.title || title || workflowId;
      checkpointCreatedAt = checkpoint.created_at || nowIso();
      loadedCheckpointStagesState = checkpoint.stages_state;
    } catch (err) {
      if (transitionedCheckpoint) {
        try {
          const current = loadWorkflowCheckpoint(logDirResolved, workflowId);
          if (current && current.status === 'running') {
            current.status = 'paused_for_orchestrator';
            current.updated_at = nowIso();
            saveWorkflowCheckpoint(logDirResolved, current);
          }
        } catch {
          /* best-effort rollback */
        }
      }
      if (runLockRelease) {
        const rel = runLockRelease;
        runLockRelease = null;
        try {
          await rel();
        } catch {
          /* ignore */
        }
      }
      throw err;
    } finally {
      if (claimRelease) {
        const rel = claimRelease;
        claimRelease = null;
        try {
          await rel();
        } catch {
          /* ignore */
        }
      }
    }
  } else {
    taskId = rawInput.task_id || argTaskId || null;
    if (rawInput.workflow_id) {
      workflowId = sanitizeWorkflowId(rawInput.workflow_id);
    } else if (taskId) {
      try {
        workflowId = sanitizeWorkflowId(taskId);
      } catch {
        workflowId = generateScopeId('wf', taskId);
      }
    } else {
      workflowId = generateScopeId('wf', title || 'run');
    }
    if (!taskId) taskId = workflowId;
    preferPaid = rawInput.prefer_paid === true;
    const explicitMax = parseExplicitMaxTotalReworks(rawInput.max_total_reworks);
    if (explicitMax !== null) {
      wfConfig = { ...currentWfConfig, max_total_reworks: explicitMax };
      configSnapshot = {
        workflow: { ...wfConfig },
        blackboard: { ...currentBbConfig },
        concurrency: { ...currentConcurrency },
      };
    }
    const validated = validateWorkflowPlan(
      {
        stages: rawInput.stages,
        initial_blackboard: rawInput.initial_blackboard || [],
      },
      { workflow: wfConfig, blackboard: bbConfig, concurrency: concurrencyConfig },
    );
    stages = validated.stages;
    stageMap = validated.stageMap;
    maxTotalReworks = validated.maxTotalReworks;
    configSnapshot = validated.configSnapshot;
    wfConfig = configSnapshot.workflow;
    bbConfig = configSnapshot.blackboard;
    concurrencyConfig = configSnapshot.concurrency;
    blackboardId = rawInput.blackboard_id
      ? sanitizeScopeId(rawInput.blackboard_id)
      : generateScopeId('bb', workflowId);
    checkpointPath = getWorkflowCheckpointPath(logDirResolved, workflowId);
    try {
      runLockRelease = await acquireWorkflowLock(`${checkpointPath}.run.lock`, {
        code: 'WORKFLOW_ALREADY_RUNNING',
        message: `Workflow "${workflowId}" is already running`,
      });
      // New run: validate BEFORE creating the blackboard scope (already done).
      await blackboardStore.createScope({
        scope_id: blackboardId,
        parent_task_id: taskId,
        scope_kind: 'workflow',
        title: title || workflowId,
        workspace_dir: workspaceDir,
        initial_entries: rawInput.initial_blackboard || [],
      });
    } catch (err) {
      if (runLockRelease) {
        const rel = runLockRelease;
        runLockRelease = null;
        try {
          await rel();
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
    checkpointCreatedAt = nowIso();
  }

  // -----------------------------------------------------------------------
  // Shared mutable execution state.
  // -----------------------------------------------------------------------
  const orderedStageIds = collectStageIdsInOrder(stages);

  let stagesState = {};
  let completedStageIds = new Set();
  let pausedStageIds = new Set();
  let totalReworks = resume ? asNonNegativeInt(checkpoint?.total_reworks, 0) : 0;
  let reworkCountsByStage =
    resume && checkpoint?.rework_counts_by_stage && typeof checkpoint.rework_counts_by_stage === 'object'
      ? { ...checkpoint.rework_counts_by_stage }
      : {};
  let pauseReason = null;
  let finalStatus = 'running';
  let lastBlackboardSummary = null;
  let decisionsApplied = [];

  function initStates() {
    const existingMap = new Map();
    if (loadedCheckpointStagesState) {
      if (Array.isArray(loadedCheckpointStagesState)) {
        for (const st of loadedCheckpointStagesState) {
          if (st && st.id) existingMap.set(st.id, st);
        }
      } else if (typeof loadedCheckpointStagesState === 'object') {
        for (const [id, st] of Object.entries(loadedCheckpointStagesState)) {
          if (st && typeof st === 'object') existingMap.set(id, { ...st, id: st.id || id });
        }
      }
    }
    for (const stage of stages) {
      const seed = { ...makeStageState(stage), ...(existingMap.get(stage.id) || {}) };
      seed.id = stage.id;
      seed.kind = stage.kind;
      seed.modified_files = Array.isArray(seed.modified_files) ? [...seed.modified_files] : [];
      seed.blocking_issues = Array.isArray(seed.blocking_issues) ? [...seed.blocking_issues] : [];
      stagesState[stage.id] = seed;
      if (stage.kind === 'parallel' && Array.isArray(stage.branches)) {
        for (const branch of stage.branches) {
          const bseed = { ...makeStageState(branch), ...(existingMap.get(branch.id) || {}) };
          bseed.id = branch.id;
          bseed.kind = branch.kind;
          bseed.modified_files = Array.isArray(bseed.modified_files) ? [...bseed.modified_files] : [];
          bseed.blocking_issues = Array.isArray(bseed.blocking_issues) ? [...bseed.blocking_issues] : [];
          stagesState[branch.id] = bseed;
        }
      }
    }
  }

  function recomputeSetsFromStates() {
    completedStageIds = new Set();
    pausedStageIds = new Set();
    for (const id of orderedStageIds) {
      const st = stagesState[id];
      if (!st) continue;
      if (st.status === 'ok' || st.status === 'skipped') completedStageIds.add(id);
      if (st.status === 'paused') pausedStageIds.add(id);
    }
  }

  function compactStagesStateMap() {
    const out = {};
    for (const id of orderedStageIds) {
      if (stagesState[id]) out[id] = compactStageState(stagesState[id]);
    }
    return out;
  }

  function listIdsWithStatus(predicate) {
    return orderedStageIds.filter((id) => {
      const st = stagesState[id];
      return st && predicate(st);
    });
  }

  function aggregateModifiedFiles() {
    const out = [];
    for (const id of orderedStageIds) {
      const st = stagesState[id];
      if (!st) continue;
      for (const f of Array.isArray(st.modified_files) ? st.modified_files : []) {
        if (f && !out.includes(f)) out.push(f);
      }
    }
    return out;
  }

  function buildWorkflowState() {
    return {
      workflow_id: workflowId,
      title: title || null,
      goal: rawInput.goal ?? title ?? null,
      status: finalStatus === 'running' ? 'running' : finalStatus,
      pause_reason: pauseReason ?? null,
      paused_stage_ids: listIdsWithStatus((s) => s.status === 'paused'),
      completed_stage_ids: listIdsWithStatus((s) => s.status === 'ok' || s.status === 'skipped'),
      total_reworks: totalReworks,
      max_total_reworks: maxTotalReworks,
      stages: orderedStageIds
        .filter((id) => stagesState[id])
        .map((id) => {
          const st = stagesState[id];
          const planStage = stageMap[id];
          const item = {
            ...compactStageState(st),
            name: planStage?.name || st.name || st.id,
            depends_on: Array.isArray(planStage?.depends_on) ? [...planStage.depends_on] : [],
            rework_count: Number(st.reworks) || 0,
            skip_reason: st.skip_reason ?? null,
          };
          if (st.kind === 'parallel' && planStage && Array.isArray(planStage.branches)) {
            item.branches = planStage.branches
              .map((b) => (stagesState[b.id] ? { ...compactStageState(stagesState[b.id]), name: b.name || b.id, rework_count: Number(stagesState[b.id].reworks) || 0, skip_reason: stagesState[b.id].skip_reason ?? null } : null))
              .filter(Boolean);
          }
          return item;
        }),
    };
  }

  function syncTaskState() {
    if (!stateStore || typeof stateStore.updateTask !== 'function') return;
    try {
      stateStore.updateTask(workflowId, {
        workflow_id: workflowId,
        blackboard_id: blackboardId,
        blackboard_summary: lastBlackboardSummary,
        modified_files: aggregateModifiedFiles(),
        workflow_state: buildWorkflowState(),
      });
    } catch {
      /* non-fatal */
    }
  }

  function buildCheckpoint(statusValue, prValue) {
    return {
      workflow_id: workflowId,
      task_id: taskId,
      title: title || workflowId,
      blackboard_id: blackboardId,
      status: statusValue,
      pause_reason: prValue ?? pauseReason ?? null,
      created_at: checkpointCreatedAt,
      updated_at: nowIso(),
      config_snapshot: clone(configSnapshot),
      stages: clone(stages),
      stages_state: compactStagesStateMap(),
      total_reworks: totalReworks,
      max_total_reworks: maxTotalReworks,
      prefer_paid: preferPaid === true,
      rework_counts_by_stage: { ...reworkCountsByStage },
      completed_stage_ids: listIdsWithStatus((s) => s.status === 'ok' || s.status === 'skipped'),
      paused_stage_ids: listIdsWithStatus((s) => s.status === 'paused'),
      pending_stage_ids: listIdsWithStatus((s) => s.status === 'pending'),
      stage_overrides: appliedOverrides,
      decisions: decisionsApplied,
    };
  }

  function persistCheckpoint(statusValue = 'running', prValue = null) {
    try {
      saveWorkflowCheckpoint(logDirResolved, buildCheckpoint(statusValue, prValue));
    } catch {
      /* checkpoint persistence best effort during execution; final save follows */
    }
  }

  function isCancelled() {
    if (signal && signal.aborted) return true;
    if (stateStore) {
      try {
        if (typeof stateStore.reloadFromDisk === 'function') stateStore.reloadFromDisk();
        const task =
          typeof stateStore.getTask === 'function'
            ? stateStore.getTask(workflowId, { reload: false })
            : null;
        if (task && task.status === 'cancelled') return true;
      } catch {
        /* non-fatal */
      }
    }
    return false;
  }

  async function refreshScope() {
    try {
      const scope = await blackboardStore.getScope(blackboardId);
      if (scope) {
        lastBlackboardSummary = summarizeBlackboard(scope);
      }
      return scope;
    } catch {
      return null;
    }
  }

  async function appendEntriesSafe(entries, allowOrchestrator = false) {
    if (!Array.isArray(entries) || entries.length === 0) return null;
    try {
      const res = await blackboardStore.appendEntries(blackboardId, entries, {
        allowOrchestrator: allowOrchestrator === true,
      });
      if (res && res.summary) lastBlackboardSummary = res.summary;
      return res;
    } catch {
      return null;
    }
  }

  function resultsMapForWhen() {
    const map = {};
    for (const id of orderedStageIds) {
      const st = stagesState[id];
      if (!st) continue;
      map[id] = {
        status: st.status,
        verdict: st.verdict,
        verify_passed: st.verify_passed,
      };
    }
    return map;
  }

  function resolveReworkTarget(stage) {
    if (stage.rework_target) {
      const target = stageMap[stage.rework_target];
      if (target && target.kind === 'implement') return target;
      return null;
    }
    const ownIdx = stages.findIndex((s) => s.id === stage.id);
    const limitIdx = ownIdx >= 0 ? ownIdx : stages.length;
    for (let i = limitIdx - 1; i >= 0; i -= 1) {
      if (stages[i].kind === 'implement') return stages[i];
    }
    return null;
  }

  function resolveMaxReworks(stage, fallback) {
    if (stage.max_reworks === undefined || stage.max_reworks === null) return fallback;
    return asNonNegativeInt(stage.max_reworks, fallback);
  }

  function inputOnBlock(stage) {
    const value = stage.on_blocker ?? rawInput.on_blocker ?? 'pause';
    return String(value).trim().toLowerCase() === 'continue' ? 'continue' : 'pause';
  }

  function buildUpstreamSummary(currentStage) {
    const lines = [];
    const completedIds = [];
    for (const id of orderedStageIds) {
      const st = stagesState[id];
      if (!st) continue;
      if (id === currentStage.id) continue;
      if (st.status !== 'ok' && st.status !== 'partial') continue;
      // Branches are only relevant to their parallel container's siblings.
      if (id === currentStage.id) continue;
      if (st.summary) completedIds.push({ id, kind: st.kind, summary: st.summary, verdict: st.verdict });
    }
    const recent = completedIds.slice(-8);
    for (const item of recent) {
      const summary = truncateText(
        stripReasoningAndControl(item.summary || '').replace(/\s+/g, ' ').trim(),
        220,
      );
      if (!summary) continue;
      lines.push(
        `- [${item.id}/${item.kind}]${item.verdict ? ` verdict=${item.verdict}` : ''} ${summary}`,
      );
    }
    if (lines.length === 0) return '';
    return `## Upstream Stage Summaries (filtered)\n${lines.join('\n')}`;
  }

  async function buildStageContext(stage, reworkContext = null) {
    const scope = await refreshScope();
    const blackboardSection = buildBlackboardPromptSection(scope, {
      stageId: stage.id,
      shardId: stage.shard_id,
      maxChars: bbConfig.max_prompt_chars,
      maxEntries: bbConfig.max_prompt_entries,
      readOnly: scope?.archived === true,
    });
    const upstream = buildUpstreamSummary(stage);
    const parts = [];
    if (upstream) parts.push(upstream);
    if (reworkContext) parts.push(reworkContext);
    if (blackboardSection) parts.push(blackboardSection);
    return parts.join('\n\n');
  }

  function appendPromptContext(baseText, context) {
    const base = String(baseText ?? '').trim();
    if (!context) return base;
    return base ? `${base}\n\n${context}` : context;
  }

  function buildStagePayload(stage, kind, context) {
    const payload = {};
    const stageInput =
      stage.input && typeof stage.input === 'object' && !Array.isArray(stage.input)
        ? stage.input
        : null;
    const copyKeys = [
      'workspace_dir',
      'target_paths',
      'allowed_files',
      'verify_command',
      'profile',
      'timeout_sec',
      'mode',
      'focus_areas',
      'attachments',
      'multimodal',
      'multimodal_mode',
      'prefer_paid',
      'max_fix_rounds',
      'isolate_worktree',
      'fail_fast',
      'max_concurrency',
      'tasks',
      'shared_sop',
      'goal',
      'session_id',
      'review_after_verify',
      'max_chars',
      'model',
      'variant',
      'deadline_sec',
      'command_or_goal',
      'command',
      'question',
      'spec',
      'content',
      'prompt',
      'sop',
    ];
    if (stageInput) {
      for (const [key, value] of Object.entries(stageInput)) {
        if (value !== undefined) payload[key] = clone(value);
      }
    }
    for (const key of copyKeys) {
      if (stage[key] !== undefined) payload[key] = clone(stage[key]);
    }
    if (stageInput && stageInput.prefer_paid === false) {
      payload.prefer_paid = false;
    } else if (stageInput && stageInput.prefer_paid === true) {
      payload.prefer_paid = true;
    } else if (stage.prefer_paid === false || stage.prefer_paid === true) {
      payload.prefer_paid = stage.prefer_paid;
    } else if (preferPaid === true) {
      payload.prefer_paid = true;
    }
    if (!payload.workspace_dir && workspaceDir) payload.workspace_dir = workspaceDir;

    if (kind === 'explore') {
      const base =
        stage.question
        ?? stage.prompt
        ?? stage.spec
        ?? stage.content
        ?? `Explore for workflow ${workflowId}, stage ${stage.id}`;
      payload.question = appendPromptContext(base, context);
    } else if (kind === 'implement') {
      const base =
        stage.spec
        ?? stage.prompt
        ?? stage.question
        ?? stage.content
        ?? `Implement stage ${stage.id} for workflow ${workflowId}`;
      const baseWithAppend = stage.spec_append
        ? `${String(base)}\n\n${String(stage.spec_append)}`
        : base;
      payload.spec = appendPromptContext(baseWithAppend, context);
      const rawFixRounds =
        stage.max_fix_rounds ?? payload.max_fix_rounds ?? wfConfig.default_verify_fix_rounds;
      const parsed = Number(rawFixRounds);
      const clamped = Math.max(
        1,
        Math.min(
          Number.isFinite(parsed) && parsed > 0
            ? Math.floor(parsed)
            : wfConfig.default_verify_fix_rounds,
          Math.max(1, wfConfig.default_verify_fix_rounds),
        ),
      );
      payload.max_fix_rounds = clamped;
    } else if (kind === 'verify') {
      const base =
        stage.command_or_goal
        ?? stage.command
        ?? stage.goal
        ?? stage.prompt
        ?? stage.question
        ?? `Verify stage ${stage.id}`;
      payload.command_or_goal = String(base);
      if (!payload.command) payload.command = stage.command ?? String(base);
      payload.goal = appendPromptContext(String(base), context);
    } else if (kind === 'review') {
      payload.mode = stage.mode || 'diff_review';
      const base =
        stage.content
        ?? stage.prompt
        ?? stage.spec
        ?? stage.question
        ?? '';
      payload.content = appendPromptContext(base, context);
    } else if (kind === 'swarm') {
      payload.mode = stage.mode || 'readonly';
      const base =
        stage.shared_sop
        ?? stage.sop
        ?? stage.prompt
        ?? stage.spec
        ?? `Swarm stage ${stage.id} for workflow ${workflowId}`;
      payload.shared_sop = appendPromptContext(base, context);
      if (!Array.isArray(payload.tasks)) payload.tasks = Array.isArray(stage.tasks) ? clone(stage.tasks) : [];
      payload.blackboard_id = blackboardId;
    }
    return payload;
  }

  function getRouterFn(kind) {
    const fn =
      routerFns?.[kind]
      ?? routerFns?.[`route_${kind}`]
      ?? routerFns?.[`route${kind.charAt(0).toUpperCase()}${kind.slice(1)}`];
    return typeof fn === 'function' ? fn : null;
  }

  async function invokeRouter(kind, payload) {
    const fn = getRouterFn(kind);
    const progressFn = typeof onProgress === 'function' ? onProgress : () => {};
    if (!fn) {
      return {
        status: 'failed',
        summary: `Router function for kind "${kind}" is unavailable`,
        error: `MISSING_ROUTER_FN:${kind}`,
      };
    }
    try {
      const result = await fn(payload, {
        enforceSyncDeadline: false,
        asyncTask: true,
        signal,
        parentTaskId: workflowId,
        onProgress: progressFn,
      });
      if (result && typeof result === 'object') return result;
      return {
        status: 'failed',
        summary: 'Router returned a non-object result',
        error: 'INVALID_ROUTER_RESULT',
      };
    } catch (err) {
      const message = err?.message || String(err);
      if (signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        return { status: 'cancelled', summary: 'Cancelled', error: message };
      }
      throw err;
    }
  }

  function formatReworkContext(triggerStage, triggerResult) {
    const issues =
      Array.isArray(triggerResult.blocking_issues) && triggerResult.blocking_issues.length > 0
        ? triggerResult.blocking_issues
        : [
          triggerResult.summary
          || triggerResult.error
          || `${triggerStage.kind} reported ${triggerResult.verdict || triggerResult.status}`,
        ];
    const lines = [
      `## Rework Requested by ${triggerStage.id} (${triggerStage.kind})`,
      `Status: ${triggerResult.status}${triggerResult.verdict ? `, verdict=${triggerResult.verdict}` : ''}`,
      'Address these blocking issues before finishing:',
      ...issues.slice(0, 8).map((issue) => `- ${truncateText(issue, 300)}`),
    ];
    return lines.join('\n');
  }

  function pauseStage(stage, reason, message = null) {
    const state = stagesState[stage.id];
    if (state) {
      state.status = 'paused';
      state.pause_reason = reason;
      if (message && !state.error) state.error = truncateText(String(message), 600);
      state.finished_at = nowIso();
      pausedStageIds.add(stage.id);
    }
    if (!pauseReason) pauseReason = reason;
    syncTaskState();
    persistCheckpoint('running');
    return {
      ok: false,
      paused: true,
      cancelled: false,
      pauseReason: reason,
      stageId: stage.id,
      state,
      summary: state?.summary ?? message ?? null,
      modifiedFiles: state?.modified_files ? [...state.modified_files] : [],
    };
  }

  function describeConflicts(conflicts) {
    return conflicts
      .slice(0, 6)
      .map((c) => {
        const key = c.contract_key ? ` key=${c.contract_key}` : '';
        return `${c.reason || 'conflict'}${key} (existing=${c.existing_author || '?'}, incoming=${c.incoming_author || '?'})`;
      })
      .join('; ');
  }

  async function processStageAttempt(stage, reworkContext = null) {
    const kind = stage.kind;
    const state = stagesState[stage.id];
    state.attempts = (Number(state.attempts) || 0) + 1;
    state.status = 'running';
    state.started_at = state.started_at || nowIso();
    state.finished_at = null;
    state.error = null;
    state.pause_reason = null;
    syncTaskState();

    const context = await buildStageContext(stage, reworkContext);
    const payload = buildStagePayload(stage, kind, context);
    const raw = await invokeRouter(kind, payload);
    const normalized = normalizeStageResult(kind, raw);

    const extractionText = String(
      raw?.summary ?? raw?.cleanedText ?? raw?.text ?? normalized.summary ?? '',
    );
    const extracted = extractBlackboardEntriesFromText(extractionText, {
      maxPerCall: 6,
      maxTitleChars: 120,
      maxEntryChars: bbConfig.max_entry_chars,
    });
    const workerEntries = extracted.entries.map((entry) => ({
      ...entry,
      stage_id: stage.id,
    }));

    let cleanedSummary = stripReasoningAndControl(
      extracted.cleanedText || normalized.summary || raw?.summary || '',
    ).trim();
    if (!cleanedSummary) {
      cleanedSummary = stripReasoningAndControl(normalized.summary || '').trim();
    }
    normalized.summary = truncateText(cleanedSummary, wfConfig.max_stage_summary_chars);

    let conflictDetected = false;
    let conflicts = [];
    const fatalBlockerFromWorker =
      extracted.hasFatalBlocker
      || workerEntries.some((e) => e.type === 'blocker' && e.severity === 'fatal');

    if (workerEntries.length > 0) {
      const scopeBefore = await refreshScope();
      const preConflicts = detectContractConflicts(scopeBefore?.entries || [], workerEntries);
      const appendRes = await appendEntriesSafe(workerEntries, false);
      const postConflicts = Array.isArray(appendRes?.conflicts) ? appendRes.conflicts : [];
      conflicts = [...preConflicts, ...postConflicts];
      const seenConflict = new Set();
      conflicts = conflicts.filter((c) => {
        const k = `${c.existing_entry_id}|${c.incoming_entry_id}|${c.reason}|${c.contract_key}`;
        if (seenConflict.has(k)) return false;
        seenConflict.add(k);
        return true;
      });
      if (conflicts.length > 0) conflictDetected = true;
    }

    if (conflictDetected) {
      await appendEntriesSafe(
        [
          {
            type: 'blocker',
            severity: 'fatal',
            title: 'Contract conflict detected',
            content: truncateText(describeConflicts(conflicts), 400),
            stage_id: stage.id,
            author: 'L0',
          },
        ],
        true,
      );
    }

    if (kind === 'review' && normalized.status === 'ok' && normalized.verdict) {
      await appendEntriesSafe(
        [
          {
            type: 'review',
            severity: String(normalized.verdict).toUpperCase() === 'BLOCK' ? 'warning' : 'info',
            title: `Review verdict: ${normalized.verdict}`,
            content: normalized.summary || String(normalized.verdict),
            stage_id: stage.id,
            author: 'L0',
          },
        ],
        true,
      );
    }

    if (kind === 'explore' && normalized.status === 'ok' && workerEntries.length === 0) {
      await appendEntriesSafe(
        [
          {
            type: 'finding',
            severity: 'info',
            title: `Explore findings: ${stage.id}`,
            content: normalized.summary || 'No summary produced',
            stage_id: stage.id,
            author: 'L0',
          },
        ],
        true,
      );
    }

    state.raw_status = normalized.raw_status;
    state.status = normalized.status;
    state.verify_passed = normalized.verify_passed;
    state.verdict = normalized.verdict;
    state.review_plumbing_error = normalized.review_plumbing_error;
    state.summary = normalized.summary;
    state.modified_files = mergeUniqueStrings(state.modified_files, normalized.modified_files);
    state.blocking_issues = normalized.blocking_issues;
    state.model_used = normalized.model_used;
    state.log_path = normalized.log_path;
    state.duration_ms = normalized.duration_ms;
    state.child_task_id = normalized.child_task_id;
    state.error = normalized.error;
    state.finished_at = nowIso();

    syncTaskState();
    persistCheckpoint('running');

    return {
      normalized,
      workerEntries,
      extracted,
      conflicts,
      conflictDetected,
      fatalBlocker: fatalBlockerFromWorker || conflictDetected,
      summary: normalized.summary,
    };
  }

  async function runReworkTarget(targetStage, triggerStage, triggerResult) {
    if (isCancelled()) {
      return { ok: false, cancelled: true, paused: false, pauseReason: 'cancelled' };
    }
    const targetState = stagesState[targetStage.id];
    if (targetState) {
      targetState.reworks = (Number(targetState.reworks) || 0) + 1;
    }
    const reworkContext = formatReworkContext(triggerStage, triggerResult);
    completedStageIds.delete(targetStage.id);
    return runStage(targetStage, { reworkContext, forceRerun: true });
  }

  function intermediateVerifyStages(targetStage, reviewStage) {
    const targetIdx = stages.findIndex((s) => s.id === targetStage.id);
    const reviewIdx = stages.findIndex((s) => s.id === reviewStage.id);
    if (targetIdx < 0 || reviewIdx < 0 || reviewIdx <= targetIdx) return [];
    return stages
      .slice(targetIdx + 1, reviewIdx)
      .filter((s) => s.kind === 'verify');
  }

  function markTriggerPaused(stage, reason) {
    const state = stagesState[stage.id];
    if (!state) return;
    state.status = 'paused';
    state.pause_reason = reason;
    state.finished_at = nowIso();
    pausedStageIds.add(stage.id);
    if (!pauseReason) pauseReason = reason;
  }

  async function runStage(stage, options = {}) {
    const state = stagesState[stage.id];
    if (!state) {
      stagesState[stage.id] = makeStageState(stage);
    }
    const st = stagesState[stage.id];
    if ((st.status === 'skipped' || st.status === 'ok') && options.forceRerun !== true) {
      return {
        ok: true,
        skipped: st.status === 'skipped',
        cancelled: false,
        paused: false,
        state: st,
        summary: st.summary,
        modifiedFiles: st.modified_files ? [...st.modified_files] : [],
      };
    }

    if (options.forceRerun === true) {
      completedStageIds.delete(stage.id);
      pausedStageIds.delete(stage.id);
    }

    if (!options.reworkContext && options.forceRerun !== true) {
      // Evaluate optional when condition before running.
      if (stage.when !== undefined) {
        const scope = await refreshScope();
        const verdict = evaluateWhenCondition(stage.when, resultsMapForWhen(), scope);
        if (!verdict.matched) {
          st.status = 'skipped';
          st.pause_reason = null;
          st.summary = truncateText(
            `Skipped: ${verdict.reason || 'when condition not matched'}`,
            wfConfig.max_stage_summary_chars,
          );
          st.finished_at = nowIso();
          completedStageIds.add(stage.id);
          syncTaskState();
          persistCheckpoint('running');
          return {
            ok: true,
            skipped: true,
            cancelled: false,
            paused: false,
            state: st,
            summary: st.summary,
            modifiedFiles: st.modified_files ? [...st.modified_files] : [],
          };
        }
      }
    }

    if (isCancelled()) {
      st.status = 'cancelled';
      st.pause_reason = 'cancelled';
      st.finished_at = nowIso();
      syncTaskState();
      return {
        ok: false,
        paused: false,
        cancelled: true,
        pauseReason: 'cancelled',
        state: st,
        summary: st.summary,
        modifiedFiles: st.modified_files ? [...st.modified_files] : [],
      };
    }

    let plumbingRetries = 0;
    for (;;) {
      if (isCancelled()) {
        st.status = 'cancelled';
        st.pause_reason = 'cancelled';
        st.finished_at = nowIso();
        syncTaskState();
        return {
          ok: false,
          paused: false,
          cancelled: true,
          pauseReason: 'cancelled',
          state: st,
          summary: st.summary,
          modifiedFiles: st.modified_files ? [...st.modified_files] : [],
        };
      }

      const attempt = await processStageAttempt(stage, options.reworkContext || null);
      const res = attempt.normalized;
      const onBlock = inputOnBlock(stage);

      if (res.status === 'cancelled') {
        st.status = 'cancelled';
        st.pause_reason = 'cancelled';
        st.finished_at = nowIso();
        syncTaskState();
        return {
          ok: false,
          paused: false,
          cancelled: true,
          pauseReason: 'cancelled',
          state: st,
          summary: res.summary,
          modifiedFiles: st.modified_files ? [...st.modified_files] : [],
        };
      }

      if (attempt.conflictDetected && onBlock !== 'continue') {
        return pauseStage(
          stage,
          'contract_conflict',
          'Contract conflict detected',
        );
      }

      if (attempt.fatalBlocker && onBlock !== 'continue') {
        return pauseStage(
          stage,
          'fatal_blocker',
          res.summary || 'Fatal blocker emitted',
        );
      }

      if (stage.kind === 'review') {
        if (res.review_plumbing_error) {
          if (plumbingRetries < 1) {
            plumbingRetries += 1;
            continue;
          }
          return pauseStage(
            stage,
            'stage_failed',
            res.error || res.summary || 'Review plumbing error',
          );
        }
        if (res.status !== 'ok') {
          return pauseStage(
            stage,
            'stage_failed',
            res.error || res.summary || `Review ${res.status}`,
          );
        }
        if (String(res.verdict || '').toUpperCase() === 'BLOCK') {
          const target = resolveReworkTarget(stage);
          const stageReworks = Number(reworkCountsByStage[stage.id] || 0);
          const limit = resolveMaxReworks(stage, wfConfig.default_review_rework_rounds);
          const autoReworkAllowed = stage.auto_rework !== false;
          if (
            !target
            || !autoReworkAllowed
            || stageReworks >= limit
            || totalReworks >= maxTotalReworks
          ) {
            const pr = stageReworks > 0 ? 'rework_limit_exceeded' : 'review_blocked';
            return pauseStage(stage, pr, res.summary || 'Review verdict BLOCK');
          }
          totalReworks += 1;
          reworkCountsByStage[stage.id] = stageReworks + 1;
          st.reworks = (Number(st.reworks) || 0) + 1;
          const targetOutcome = await runReworkTarget(target, stage, res);
          if (!targetOutcome.ok) {
            if (targetOutcome.cancelled) {
              st.status = 'cancelled';
              st.pause_reason = 'cancelled';
              return { ...targetOutcome, ok: false, cancelled: true };
            }
            if (!pausedStageIds.has(stage.id)) {
              markTriggerPaused(stage, targetOutcome.pauseReason || 'stage_failed');
            }
            return { ...targetOutcome, ok: false, paused: true };
          }
          const inters = intermediateVerifyStages(target, stage);
          for (const verifyStage of inters) {
            const vOut = await runStage(verifyStage, { forceRerun: true });
            if (!vOut.ok) {
              if (vOut.cancelled) {
                st.status = 'cancelled';
                st.pause_reason = 'cancelled';
                return { ...vOut, ok: false, cancelled: true };
              }
              if (!pausedStageIds.has(stage.id)) {
                markTriggerPaused(stage, vOut.pauseReason || 'stage_failed');
              }
              return { ...vOut, ok: false, paused: true };
            }
          }
          // Loop back and re-run review.
          continue;
        }
        st.status = 'ok';
        st.pause_reason = null;
        st.finished_at = nowIso();
        completedStageIds.add(stage.id);
        syncTaskState();
        persistCheckpoint('running');
        return {
          ok: true,
          paused: false,
          cancelled: false,
          state: st,
          summary: st.summary,
          modifiedFiles: st.modified_files ? [...st.modified_files] : [],
        };
      }

      if (stage.kind === 'verify') {
        if (res.verify_passed === true || res.status === 'ok') {
          st.status = 'ok';
          st.verify_passed = true;
          st.pause_reason = null;
          st.finished_at = nowIso();
          completedStageIds.add(stage.id);
          syncTaskState();
          persistCheckpoint('running');
          return {
            ok: true,
            paused: false,
            cancelled: false,
            state: st,
            summary: st.summary,
            modifiedFiles: st.modified_files ? [...st.modified_files] : [],
          };
        }
        const target = resolveReworkTarget(stage);
        const stageReworks = Number(reworkCountsByStage[stage.id] || 0);
        const limit = resolveMaxReworks(stage, wfConfig.default_verify_fix_rounds);
        if (!target || stageReworks >= limit || totalReworks >= maxTotalReworks) {
          const pr = target ? 'rework_limit_exceeded' : 'stage_failed';
          return pauseStage(stage, pr, res.summary || 'Verify failed');
        }
        totalReworks += 1;
        reworkCountsByStage[stage.id] = stageReworks + 1;
        st.reworks = (Number(st.reworks) || 0) + 1;
        const targetOutcome = await runReworkTarget(target, stage, res);
        if (!targetOutcome.ok) {
          if (targetOutcome.cancelled) {
            st.status = 'cancelled';
            st.pause_reason = 'cancelled';
            return { ...targetOutcome, ok: false, cancelled: true };
          }
          if (!pausedStageIds.has(stage.id)) {
            markTriggerPaused(stage, targetOutcome.pauseReason || 'stage_failed');
          }
          return { ...targetOutcome, ok: false, paused: true };
        }
        continue;
      }

      if (stage.kind === 'implement') {
        if (res.status === 'ok') {
          st.status = 'ok';
          st.pause_reason = null;
          st.finished_at = nowIso();
          completedStageIds.add(stage.id);
          syncTaskState();
          persistCheckpoint('running');
          return {
            ok: true,
            paused: false,
            cancelled: false,
            state: st,
            summary: st.summary,
            modifiedFiles: st.modified_files ? [...st.modified_files] : [],
          };
        }
        return pauseStage(
          stage,
          'stage_failed',
          res.error || res.summary || `Implement ${res.status}`,
        );
      }

      if (stage.kind === 'swarm') {
        if (res.status === 'ok' || res.status === 'partial') {
          st.status = res.status;
          st.pause_reason = null;
          st.finished_at = nowIso();
          if (res.status === 'ok') completedStageIds.add(stage.id);
          syncTaskState();
          persistCheckpoint('running');
          return {
            ok: res.status === 'ok',
            paused: false,
            cancelled: false,
            pauseReason: res.status === 'partial' ? 'partial_failure' : null,
            state: st,
            summary: st.summary,
            modifiedFiles: st.modified_files ? [...st.modified_files] : [],
          };
        }
        return pauseStage(
          stage,
          'stage_failed',
          res.error || res.summary || `Swarm ${res.status}`,
        );
      }

      if (stage.kind === 'explore') {
        if (res.status === 'ok') {
          st.status = 'ok';
          st.pause_reason = null;
          st.finished_at = nowIso();
          completedStageIds.add(stage.id);
          syncTaskState();
          persistCheckpoint('running');
          return {
            ok: true,
            paused: false,
            cancelled: false,
            state: st,
            summary: st.summary,
            modifiedFiles: st.modified_files ? [...st.modified_files] : [],
          };
        }
        return pauseStage(
          stage,
          'stage_failed',
          res.error || res.summary || `Explore ${res.status}`,
        );
      }

      if (res.status === 'ok') {
        st.status = 'ok';
        st.pause_reason = null;
        st.finished_at = nowIso();
        completedStageIds.add(stage.id);
        syncTaskState();
        persistCheckpoint('running');
        return {
          ok: true,
          paused: false,
          cancelled: false,
          state: st,
          summary: st.summary,
          modifiedFiles: st.modified_files ? [...st.modified_files] : [],
        };
      }
      return pauseStage(stage, 'stage_failed', res.error || res.summary || 'Stage failed');
    }
  }

  async function runParallelStage(stage) {
    const containerState = stagesState[stage.id];
    if (containerState.status === 'skipped' || containerState.status === 'ok') {
      return {
        ok: true,
        skipped: containerState.status === 'skipped',
        paused: false,
        cancelled: false,
        state: containerState,
        summary: containerState.summary,
        modifiedFiles: containerState.modified_files ? [...containerState.modified_files] : [],
      };
    }
    if (stage.when !== undefined) {
      const scope = await refreshScope();
      const verdict = evaluateWhenCondition(stage.when, resultsMapForWhen(), scope);
      if (!verdict.matched) {
        containerState.status = 'skipped';
        containerState.summary = truncateText(
          `Skipped: ${verdict.reason || 'when condition not matched'}`,
          wfConfig.max_stage_summary_chars,
        );
        containerState.finished_at = nowIso();
        completedStageIds.add(stage.id);
        for (const branch of stage.branches) {
          const bst = stagesState[branch.id];
          if (bst && bst.status === 'pending') {
            bst.status = 'skipped';
            bst.summary = 'Parent parallel stage skipped';
            bst.finished_at = nowIso();
            completedStageIds.add(branch.id);
          }
        }
        syncTaskState();
        persistCheckpoint('running');
        return {
          ok: true,
          skipped: true,
          paused: false,
          cancelled: false,
          state: containerState,
          summary: containerState.summary,
          modifiedFiles: [],
        };
      }
    }
    if (isCancelled()) {
      containerState.status = 'cancelled';
      containerState.pause_reason = 'cancelled';
      containerState.finished_at = nowIso();
      return { ok: false, paused: false, cancelled: true, pauseReason: 'cancelled', state: containerState };
    }

    containerState.status = 'running';
    containerState.attempts = (Number(containerState.attempts) || 0) + 1;
    containerState.started_at = containerState.started_at || nowIso();
    containerState.error = null;
    containerState.pause_reason = null;
    syncTaskState();
    persistCheckpoint('running');

    const maxTotal = Math.min(
      wfConfig.max_parallel_per_stage,
      concurrencyConfig.max_parallel_tasks || DEFAULT_CONCURRENCY.max_parallel_tasks,
    );
    const maxWrites = Math.min(
      wfConfig.max_parallel_per_stage,
      concurrencyConfig.max_parallel_writes || DEFAULT_CONCURRENCY.max_parallel_writes,
    );
    const needsWriteSlot = (branch) =>
      branch.kind === 'implement'
      && !(branch.isolate_worktree === true || stage.isolate_worktree === true);

    const pendingBranches = stage.branches.filter((b) => {
      const bs = stagesState[b.id];
      return bs && bs.status !== 'ok' && bs.status !== 'skipped';
    });

    const poolResult = await runPool(pendingBranches, (branch) => runStage(branch), {
      maxTotal: Math.max(1, maxTotal),
      maxWrites: Math.max(1, maxWrites),
      isWrite: needsWriteSlot,
      canLaunch: (branch) => {
        const deps = Array.isArray(branch.depends_on) ? branch.depends_on : [];
        return deps.every((d) => completedStageIds.has(d));
      },
      onOutcome: (res) => {
        const branch = res.item;
        const outcome = res.outcome;
        if (!outcome) return;
        if (outcome.ok) {
          completedStageIds.add(branch.id);
        } else if (outcome.paused) {
          pausedStageIds.add(branch.id);
          if (!pauseReason) pauseReason = outcome.pauseReason || 'stage_failed';
        } else if (outcome.cancelled) {
          if (!pauseReason) pauseReason = 'cancelled';
        }
      },
    });

    const failedOutcome = poolResult.outcomes.find((r) => !r.outcome?.ok);
    if (poolResult.cancelled || failedOutcome?.outcome?.cancelled) {
      containerState.status = 'cancelled';
      containerState.pause_reason = 'cancelled';
      containerState.finished_at = nowIso();
      syncTaskState();
      return {
        ok: false,
        paused: false,
        cancelled: true,
        pauseReason: 'cancelled',
        state: containerState,
        summary: 'Cancelled',
        modifiedFiles: containerState.modified_files ? [...containerState.modified_files] : [],
      };
    }

    const hasPaused = poolResult.outcomes.some((r) => r.outcome?.paused || !r.outcome?.ok);
    if (hasPaused || poolResult.stopped || pendingBranches.length > 0 && poolResult.pendingIds.length > 0 && poolResult.outcomes.some((r) => !r.outcome?.ok)) {
      const reason =
        pauseReason
        || poolResult.outcomes.find((r) => r.outcome?.pauseReason)?.outcome?.pauseReason
        || 'stage_failed';
      containerState.status = 'paused';
      containerState.pause_reason = reason;
      containerState.finished_at = nowIso();
      pausedStageIds.add(stage.id);
      if (!pauseReason) pauseReason = reason;
      syncTaskState();
      persistCheckpoint('running');
      return {
        ok: false,
        paused: true,
        cancelled: false,
        pauseReason: reason,
        state: containerState,
        summary: containerState.summary,
        modifiedFiles: containerState.modified_files ? [...containerState.modified_files] : [],
      };
    }

    // Every branch should be ok/skipped (including any previously completed ones).
    const allDone = stage.branches.every((b) => {
      const bs = stagesState[b.id];
      return bs && (bs.status === 'ok' || bs.status === 'skipped' || bs.status === 'partial');
    });
    if (!allDone) {
      const anyPartial = stage.branches.some((b) => stagesState[b.id]?.status === 'partial');
      if (!anyPartial) {
        const reason = pauseReason || 'stage_failed';
        containerState.status = 'paused';
        containerState.pause_reason = reason;
        containerState.finished_at = nowIso();
        pausedStageIds.add(stage.id);
        syncTaskState();
        return { ok: false, paused: true, cancelled: false, pauseReason: reason, state: containerState };
      }
    }

    containerState.status = 'ok';
    containerState.pause_reason = null;
    containerState.summary = truncateText(
      stage.branches
        .map((b) => `${b.id}:${stagesState[b.id]?.status || 'pending'}`)
        .join(', '),
      wfConfig.max_stage_summary_chars,
    );
    containerState.finished_at = nowIso();
    completedStageIds.add(stage.id);
    syncTaskState();
    persistCheckpoint('running');
    return {
      ok: true,
      paused: false,
      cancelled: false,
      state: containerState,
      summary: containerState.summary,
      modifiedFiles: containerState.modified_files ? [...containerState.modified_files] : [],
    };
  }

  async function runTopStage(stage) {
    if (stage.kind === 'parallel') return runParallelStage(stage);
    return runStage(stage);
  }

  async function runPool(items, runItem, options) {
    const pending = items.slice();
    const running = new Map();
    let activeWrites = 0;
    let stopLaunching = false;
    let cancelled = false;
    const outcomes = [];
    let seq = 0;
    const maxTotal = Math.max(1, options.maxTotal || 1);
    const maxWrites = Math.max(1, options.maxWrites || 1);
    const isWriteFn = typeof options.isWrite === 'function' ? options.isWrite : () => false;
    const canLaunchFn = typeof options.canLaunch === 'function' ? options.canLaunch : () => true;

    while (pending.length > 0 || running.size > 0) {
      if (!stopLaunching && isCancelled()) {
        cancelled = true;
        stopLaunching = true;
      }

      if (!stopLaunching) {
        let launchedAny = true;
        while (launchedAny && pending.length > 0 && running.size < maxTotal) {
          launchedAny = false;
          for (let i = 0; i < pending.length; i += 1) {
            if (running.size >= maxTotal) break;
            const item = pending[i];
            if (!canLaunchFn(item)) continue;
            const isWrite = Boolean(isWriteFn(item));
            if (isWrite && activeWrites >= maxWrites) continue;
            pending.splice(i, 1);
            i -= 1;
            if (isWrite) activeWrites += 1;
            const key = item.id ?? `item-${seq}`;
            seq += 1;
            const promise = Promise.resolve()
              .then(() => runItem(item))
              .then((outcome) => ({ item, outcome }))
              .catch((err) => ({
                item,
                outcome: {
                  ok: false,
                  paused: false,
                  cancelled: false,
                  pauseReason: 'stage_failed',
                  error: err?.message || String(err),
                  unhandledError: err,
                },
              }))
              .finally(() => {
                running.delete(key);
                if (isWrite) activeWrites = Math.max(0, activeWrites - 1);
              });
            running.set(key, promise);
            launchedAny = true;
          }
        }
      }

      if (running.size === 0) {
        if (pending.length > 0 && !stopLaunching) {
          // Unsatisfied deps or capacity deadlock; stop launching further work.
          stopLaunching = true;
          // Mark the first unlaunchable pending item paused if it still exists.
          const stuck = pending[0];
          const st = stagesState[stuck.id];
          if (st && st.status === 'pending') {
            st.status = 'paused';
            st.pause_reason = 'stage_failed';
            st.error = 'Dependencies could not be satisfied';
            st.finished_at = nowIso();
            pausedStageIds.add(stuck.id);
            if (!pauseReason) pauseReason = 'stage_failed';
          }
        }
        if (running.size === 0) break;
      }

      let res;
      try {
        res = await Promise.race(running.values());
      } catch (err) {
        // Should not happen because promise chain catches, but keep loop safe.
        res = {
          item: null,
          outcome: {
            ok: false,
            paused: false,
            cancelled: false,
            pauseReason: 'stage_failed',
            error: err?.message || String(err),
          },
        };
      }
      outcomes.push(res);
      if (res.outcome?.cancelled) {
        cancelled = true;
        stopLaunching = true;
      } else if (!res.outcome?.ok) {
        stopLaunching = true;
      }
      if (res.item && typeof options.onOutcome === 'function') {
        try {
          options.onOutcome(res);
        } catch {
          /* non-fatal */
        }
      }
    }

    const unhandled = outcomes.find((r) => r.outcome?.unhandledError);
    if (unhandled) throw unhandled.outcome.unhandledError;

    return {
      outcomes,
      cancelled,
      stopped: stopLaunching,
      pendingIds: pending.map((p) => p.id),
    };
  }

  async function applyResumeDecisionsAndOverrides() {
    const rawDecisions = Array.isArray(rawInput.decisions)
      ? rawInput.decisions
      : rawInput.decisions !== undefined && rawInput.decisions !== null
        ? [rawInput.decisions]
        : [];

    const decisionEntries = [];
    for (const d of rawDecisions) {
      if (d === null || d === undefined) continue;
      const obj = typeof d === 'string' ? { content: d } : d;
      if (typeof obj !== 'object' || Array.isArray(obj)) continue;
      const rawType = String(obj.type ?? '').trim().toLowerCase();
      const type = BLACKBOARD_TYPES.includes(rawType) ? rawType : 'review';
      const content = obj.content ?? obj.decision ?? obj.message ?? obj.summary ?? '';
      const entry = {
        ...obj,
        type,
        authority: 'orchestrator',
        author: 'L0',
        title: obj.title || 'Orchestrator decision',
        content: content || 'Decision recorded by L0',
      };
      decisionEntries.push(entry);
      decisionsApplied.push({
        type,
        title: entry.title,
        resolves_entry_id: entry.resolves_entry_id ?? null,
      });
    }

    if (decisionEntries.length > 0) {
      await appendEntriesSafe(decisionEntries, true);
    }

    // Explicit blocker/entry resolutions from orchestrator input.
    const resolveIds = [];
    const pushResolveId = (value) => {
      if (value === null || value === undefined) return;
      if (Array.isArray(value)) {
        for (const v of value) pushResolveId(v);
        return;
      }
      const s = String(value).trim();
      if (s && !resolveIds.includes(s)) resolveIds.push(s);
    };
    pushResolveId(rawInput.resolve_blocker_ids);
    pushResolveId(rawInput.resolves_entry_id);
    pushResolveId(rawInput.resolve_blocker_id);

    for (const entryId of resolveIds) {
      try {
        if (typeof blackboardStore.resolveEntry === 'function') {
          await blackboardStore.resolveEntry(blackboardId, entryId, {
            resolved_by: 'L0',
            allowOrchestrator: true,
          });
        }
      } catch {
        /* non-fatal */
      }
    }

    // Auto-resolve paused stages' open fatal blockers if decisions were provided.
    if (decisionEntries.length > 0 && rawInput.resolve_all_blockers !== false) {
      const scopeNow = await blackboardStore.getScope(blackboardId);
      const entries = Array.isArray(scopeNow?.entries) ? scopeNow.entries : [];
      const toResolve = entries.filter(
        (e) =>
          e
          && e.type === 'blocker'
          && e.severity === 'fatal'
          && e.status === 'open'
          && (e.stage_id === null || e.stage_id === undefined || resumePausedIds.has(e.stage_id)),
      );
      for (const blocker of toResolve) {
        try {
          if (typeof blackboardStore.resolveEntry === 'function') {
            await blackboardStore.resolveEntry(blackboardId, blocker.id, {
              resolved_by: 'L0',
              allowOrchestrator: true,
            });
          }
        } catch {
          /* non-fatal */
        }
      }
    }

    await refreshScope();

    // Apply stage_overrides state effects and reset/or skip paused states.
    const overrides =
      appliedOverrides && typeof appliedOverrides === 'object' && !Array.isArray(appliedOverrides)
        ? appliedOverrides
        : {};

    for (const id of orderedStageIds) {
      const st = stagesState[id];
      if (!st) continue;
      if (st.status === 'paused') {
        if (resumeRetryPausedStages) {
          st.status = 'pending';
          st.pause_reason = null;
          st.error = null;
          st.skip_reason = null;
          pausedStageIds.delete(id);
        } else {
          st.status = 'skipped';
          st.pause_reason = null;
          st.error = null;
          st.skip_reason = 'retry_paused_stages=false';
          st.summary = truncateText(
            'Skipped: retry_paused_stages=false',
            wfConfig.max_stage_summary_chars,
          );
          st.finished_at = nowIso();
          completedStageIds.add(id);
          pausedStageIds.delete(id);
          const planStage = stageMap[id];
          if (planStage && planStage.kind === 'parallel' && Array.isArray(planStage.branches)) {
            for (const branch of planStage.branches) {
              const bst = stagesState[branch.id];
              if (bst && bst.status !== 'ok') {
                bst.status = 'skipped';
                bst.pause_reason = null;
                bst.error = null;
                bst.skip_reason = 'retry_paused_stages=false';
                bst.summary = truncateText(
                  'Skipped: retry_paused_stages=false',
                  wfConfig.max_stage_summary_chars,
                );
                bst.finished_at = nowIso();
                completedStageIds.add(branch.id);
                pausedStageIds.delete(branch.id);
              }
            }
          }
        }
      }
    }

    for (const [id, override] of Object.entries(overrides)) {
      if (!override || typeof override !== 'object' || Array.isArray(override)) continue;
      const stage = stageMap[id];
      const st = stagesState[id];
      if (!stage) continue;
      if (override.skip === true) {
        if (st) {
          st.status = 'skipped';
          st.pause_reason = null;
          st.skip_reason =
            typeof override.skip_reason === 'string' && override.skip_reason.trim()
              ? override.skip_reason.trim()
              : 'skipped_by_override';
          st.summary = truncateText(
            String(override.reason || 'Skipped by orchestrator override'),
            wfConfig.max_stage_summary_chars,
          );
          st.finished_at = nowIso();
          completedStageIds.add(id);
          pausedStageIds.delete(id);
        }
        if (stage.kind === 'parallel' && Array.isArray(stage.branches)) {
          for (const branch of stage.branches) {
            const bst = stagesState[branch.id];
            if (bst && bst.status !== 'ok') {
              bst.status = 'skipped';
              bst.pause_reason = null;
              bst.skip_reason = 'parent_parallel_skipped_by_override';
              bst.summary = 'Parent parallel stage skipped by override';
              bst.finished_at = nowIso();
              completedStageIds.add(branch.id);
              pausedStageIds.delete(branch.id);
            }
          }
        }
      }
    }

    // Recompute completed/paused sets while preserving completed states.
    for (const id of orderedStageIds) {
      const st = stagesState[id];
      if (!st) continue;
      if (st.status === 'ok' || st.status === 'skipped') completedStageIds.add(id);
      if (st.status === 'paused') pausedStageIds.add(id);
    }
  }

  // -----------------------------------------------------------------------
  // Phase 2: initialize states and live task registration.
  // -----------------------------------------------------------------------
  initStates();

  if (resume) {
    const rawPaused = Array.isArray(checkpoint?.paused_stage_ids)
      ? checkpoint.paused_stage_ids
      : [];
    resumePausedIds = new Set(rawPaused.filter((id) => typeof id === 'string'));
    for (const id of orderedStageIds) {
      const st = stagesState[id];
      if (st && st.status === 'paused') resumePausedIds.add(id);
    }
    recomputeSetsFromStates();
  } else {
    recomputeSetsFromStates();
  }

  if (!resume && stateStore && typeof stateStore.startTask === 'function') {
    try {
      const existingTask =
        typeof stateStore.getTask === 'function'
          ? stateStore.getTask(workflowId, { reload: false })
          : null;
      if (!existingTask) {
        stateStore.startTask({
          id: workflowId,
          tool: 'route_workflow',
          title: title || workflowId,
          input: rawInput,
          workflow_id: workflowId,
          blackboard_id: blackboardId,
          workflow_state: buildWorkflowState(),
          blackboard_summary: lastBlackboardSummary,
          log_dir: logDirResolved,
        });
      }
    } catch {
      /* non-fatal */
    }
  }

  let caughtError = null;

  try {
    if (resume) {
      await applyResumeDecisionsAndOverrides();
      recomputeSetsFromStates();
      if (stateStore && typeof stateStore.reopenTask === 'function') {
        try {
          stateStore.reopenTask(workflowId, {
            workflow_id: workflowId,
            blackboard_id: blackboardId,
            blackboard_summary: lastBlackboardSummary,
            workflow_state: buildWorkflowState(),
            summary: `Resumed workflow ${workflowId}`,
          });
        } catch {
          /* non-fatal */
        }
      }
    } else {
      const scope = await refreshScope();
      if (scope) lastBlackboardSummary = summarizeBlackboard(scope);
    }

    finalStatus = 'running';
    pauseReason = null;
    persistCheckpoint('running');
    syncTaskState();

    // Recompute sets and run top-level DAG in bounded waves.
    recomputeSetsFromStates();
    // Any paused states during execution stay paused; new/resumed states are pending.
    const topPending = stages.filter((s) => {
      const st = stagesState[s.id];
      return st && st.status !== 'ok' && st.status !== 'skipped';
    });

    const maxTotal = Math.min(
      wfConfig.max_parallel_per_stage,
      concurrencyConfig.max_parallel_tasks || DEFAULT_CONCURRENCY.max_parallel_tasks,
    );
    const maxWrites = Math.min(
      wfConfig.max_parallel_per_stage,
      concurrencyConfig.max_parallel_writes || DEFAULT_CONCURRENCY.max_parallel_writes,
    );
    const topIsWrite = (stage) =>
      stage.kind === 'implement'
      && !(stage.isolate_worktree === true);

    const poolResult = await runPool(topPending, (stage) => runTopStage(stage), {
      maxTotal: Math.max(1, maxTotal),
      maxWrites: Math.max(1, maxWrites),
      isWrite: topIsWrite,
      canLaunch: (stage) => {
        const deps = Array.isArray(stage.depends_on) ? stage.depends_on : [];
        return deps.every((d) => completedStageIds.has(d));
      },
      onOutcome: (res) => {
        const stage = res.item;
        const outcome = res.outcome || {};
        if (outcome.ok) {
          completedStageIds.add(stage.id);
        } else if (outcome.paused) {
          pausedStageIds.add(stage.id);
          if (!pauseReason) pauseReason = outcome.pauseReason || 'stage_failed';
        } else if (outcome.cancelled) {
          if (!pauseReason) pauseReason = 'cancelled';
        } else if (stagesState[stage.id]) {
          markTriggerPaused(stage, outcome.pauseReason || 'stage_failed');
        }
      },
    });

    const anyCancelled =
      poolResult.cancelled
      || poolResult.outcomes.some((r) => r.outcome?.cancelled);
    const anyFailed =
      poolResult.outcomes.some((r) => !r.outcome?.ok)
      || poolResult.stopped
      || poolResult.pendingIds.length > 0;

    if (anyCancelled) {
      finalStatus = 'cancelled';
      if (!pauseReason) pauseReason = 'cancelled';
      // Mark any still-pending stages as cancelled? Keep pending ids for introspection.
    } else if (anyFailed || pauseReason) {
      finalStatus = 'paused_for_orchestrator';
      if (!pauseReason) pauseReason = 'stage_failed';
    } else {
      const allDone = stages.every((s) => {
        const st = stagesState[s.id];
        return st && (st.status === 'ok' || st.status === 'skipped' || st.status === 'partial');
      });
      if (allDone && !stages.some((s) => stagesState[s.id]?.status === 'partial')) {
        finalStatus = 'ok';
      } else {
        finalStatus = 'paused_for_orchestrator';
        if (!pauseReason) pauseReason = 'stage_failed';
      }
    }
  } catch (err) {
    caughtError = err;
    finalStatus = 'failed';
    if (!pauseReason) pauseReason = 'workflow_error';
  } finally {
    const shouldArchive = finalStatus !== 'paused_for_orchestrator';
    if (shouldArchive && blackboardId) {
      try {
        if (typeof blackboardStore.archiveScope === 'function') {
          await blackboardStore.archiveScope(blackboardId);
        }
        blackboardArchived = true;
      } catch {
        blackboardArchived = false;
      }
    }
    try {
      const finalScope = await blackboardStore.getScope(blackboardId);
      if (finalScope) {
        lastBlackboardSummary = summarizeBlackboard(finalScope);
        blackboardArchived = finalScope.archived === true;
      }
    } catch {
      /* non-fatal */
    }
    try {
      saveWorkflowCheckpoint(logDirResolved, buildCheckpoint(finalStatus, pauseReason));
    } catch {
      /* non-fatal */
    }
    syncTaskState();
    if (runLockRelease) {
      const rel = runLockRelease;
      runLockRelease = null;
      try {
        await rel();
      } catch {
        /* ignore */
      }
    }
  }

  if (caughtError) throw caughtError;

  const blackboardSummary = lastBlackboardSummary || summarizeBlackboard(null);
  const blockers = Array.isArray(blackboardSummary?.highlights?.fatal_blockers)
    ? blackboardSummary.highlights.fatal_blockers.map((b) => ({
      ...b,
      severity: b?.severity || 'fatal',
    }))
    : [];
  const contracts = Array.isArray(blackboardSummary?.highlights?.contracts)
    ? blackboardSummary.highlights.contracts
    : [];
  const completedIds = listIdsWithStatus((s) => s.status === 'ok' || s.status === 'skipped');
  const pausedIds = listIdsWithStatus((s) => s.status === 'paused');
  const pendingIds = listIdsWithStatus((s) => s.status === 'pending');
  const modifiedFiles = aggregateModifiedFiles();
  const durationMs = Math.max(0, Date.now() - startedMs);

  const stageLines = [];
  for (const id of orderedStageIds) {
    const st = stagesState[id];
    if (!st) continue;
    const bits = [`${st.id}(${st.kind}): ${st.status}`];
    if (st.verdict) bits.push(`verdict=${st.verdict}`);
    if (st.verify_passed !== null && st.verify_passed !== undefined) {
      bits.push(`verify_passed=${st.verify_passed}`);
    }
    if (st.attempts > 1) bits.push(`attempts=${st.attempts}`);
    if (st.reworks > 0) bits.push(`reworks=${st.reworks}`);
    if (st.summary) {
      bits.push(truncateText(st.summary.replace(/\s+/g, ' ').trim(), 180));
    }
    stageLines.push(`- ${bits.join(' | ')}`);
  }
  const summaryParts = [
    `Workflow ${workflowId}: ${finalStatus}${pauseReason ? ` (${pauseReason})` : ''}`,
    stageLines.join('\n'),
  ];
  if (modifiedFiles.length > 0) {
    summaryParts.push(`Modified files: ${modifiedFiles.slice(0, 20).join(', ')}`);
  }
  if (blockers.length > 0) {
    summaryParts.push(`Fatal blockers: ${blockers.length}`);
  }
  const finalSummary = truncateText(
    stripReasoningAndControl(summaryParts.filter(Boolean).join('\n')),
    wfConfig.max_final_summary_chars,
  );

  return {
    status: finalStatus,
    workflow_id: workflowId,
    task_id: taskId,
    blackboard_id: blackboardId,
    blackboard_archived: blackboardArchived,
    pause_reason: pauseReason || null,
    paused_stage_ids: pausedIds,
    completed_stage_ids: completedIds,
    pending_stage_ids: pendingIds,
    total_reworks: totalReworks,
    max_total_reworks: maxTotalReworks,
    stages: orderedStageIds
      .filter((id) => stagesState[id])
      .map((id) => {
        const compact = compactStageState(stagesState[id]);
        const planStage = stageMap[id];
        if (stagesState[id].kind === 'parallel' && planStage && Array.isArray(planStage.branches)) {
          compact.branches = planStage.branches
            .map((b) => (stagesState[b.id] ? compactStageState(stagesState[b.id]) : null))
            .filter(Boolean);
        }
        return compact;
      }),
    blackboard_summary: blackboardSummary,
    blockers,
    contracts,
    modified_files: modifiedFiles,
    summary: finalSummary,
    duration_ms: durationMs,
    checkpoint_path: checkpointPath,
    log_path: checkpointPath,
  };
}
