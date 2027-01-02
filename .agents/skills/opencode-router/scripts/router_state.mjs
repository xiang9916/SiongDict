/**
 * opencode-router live delegation state store & topology builder.
 *
 * Tracks in-flight and completed delegations across L0 -> L1/L2/Shell -> Fallback tiers,
 * persists compact state snapshots to `<log_dir>/dashboard-state.json` atomically,
 * and emits real-time events for the Local Plugin Dashboard SSE stream.
 */

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_MAX_TASKS = 100;
export const STATE_FILENAME = 'dashboard-state.json';
export const TERMINAL_STATUSES = new Set([
  'completed',
  'ok',
  'failed',
  'error',
  'cancelled',
  'timed_out',
  'paused_for_orchestrator',
]);

function sleepSync(ms) {
  const waitMs = Math.max(1, Math.floor(Number(ms) || 1));
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
  } catch {
    const end = Date.now() + waitMs;
    while (Date.now() < end) {
      /* spin fallback */
    }
  }
}

function acquireStateLock(lockPath, { staleMs = 3000, timeoutMs = 1500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') return false;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          try {
            fs.rmSync(lockPath, { force: true });
          } catch {
            /* ignore */
          }
          continue;
        }
      } catch (statErr) {
        if (statErr && statErr.code === 'ENOENT') continue;
      }
      if (Date.now() >= deadline) return false;
      sleepSync(15);
    }
  }
}

function expandHome(input) {
  const s = String(input ?? '');
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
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

export function generateTaskId(tool = 'task') {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  const shortTool = String(tool).replace(/^route_/, '').replace(/[^a-z0-9]/gi, '').slice(0, 6) || 'task';
  return `${shortTool}-${ts}-${rand}`;
}

export function resolveTierNodeId(mode, level) {
  if (mode === 'shell') return 'shell';
  if (mode === 'review_scout') {
    return Number(level) > 0 ? `review_scout_fallback_${Number(level)}` : 'L4';
  }
  if (mode === 'review' || mode === 'critic') {
    return Number(level) > 0 ? `critic_fallback_${Number(level)}` : 'L3';
  }
  if (mode === 'swarm' || mode === 'swarm_readonly' || mode === 'swarm_write') {
    return Number(level) > 0 ? `fallback_${Number(level)}` : 'Swarm';
  }
  if (Number(level) > 0) return `fallback_${Number(level)}`;
  return mode === 'explore' ? 'L1' : 'L2';
}

function summarizeTitle(tool, input = {}) {
  let raw = '';
  if (tool === 'route_explore') {
    raw = String(input.question || '');
  } else if (tool === 'route_implement') {
    raw = String(input.spec || '');
  } else if (tool === 'route_verify') {
    raw = String(input.command_or_goal || '');
  } else if (tool === 'route_review') {
    const modeTag = input.mode ? `[${input.mode}] ` : '';
    raw = `${modeTag}${String(input.content || '')}`;
  } else if (tool === 'route_swarm') {
    const count = Array.isArray(input.tasks) ? input.tasks.length : Number(input.total_shards) || 0;
    const modeTag = `[Swarm ${input.mode || 'readonly'}${count ? ` · ${count}` : ''}] `;
    raw = `${modeTag}${String(input.shared_sop || '')}`;
  } else if (tool === 'route_swarm_shard') {
    raw = `${input.shard_id || 'shard'}: ${String(input.target || '')}`;
  }
  const firstLine = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean) || tool;
  return firstLine.length > 110 ? `${firstLine.slice(0, 107)}...` : firstLine;
}

/**
 * Builds the live delegation topology graph (nodes + edges) from the active
 * router-config.json tiers and the current task list.
 */
export function buildTopology(config = {}, tasks = []) {
  const exploreCfg = config?.explore || {};
  const coderCfg = config?.coder || {};
  const criticCfg = config?.critic || {};
  const reviewScoutCfg = config?.review_scout || {};
  const swarmCfg = config?.swarm || {};
  const swarmProfiles = swarmCfg?.profiles && typeof swarmCfg.profiles === 'object' ? swarmCfg.profiles : {};
  const defaultSwarmProfileName = swarmCfg.default_profile || 'coder';
  const defaultSwarmProfile = swarmProfiles[defaultSwarmProfileName] || {
    model: 'opencode-go/deepseek-v4.1-flash',
    variant: 'high',
    timeout_sec: 600,
    max_context_hint: 1000000,
  };
  const fallbacks = Array.isArray(config?.fallback_chain) ? config.fallback_chain : [];
  const criticFallbacks = Array.isArray(criticCfg?.fallback) ? criticCfg.fallback : [];

  const nodesMap = new Map();
  const addNode = (node) => {
    nodesMap.set(node.id, {
      ...node,
      active_count: 0,
      total_count: 0,
      error_count: 0,
      total_duration_ms: 0,
      completed_count: 0,
      avg_duration_ms: 0,
      status: 'idle',
      active_tasks: [],
    });
  };

  addNode({
    id: 'L0',
    label: 'L0 Orchestrator',
    role: 'orchestrator',
    tier: 'L0',
    model: 'Antigravity L0',
    variant: '',
    model_spec: 'Antigravity L0',
    max_context_hint: null,
    timeout_sec: null,
  });

  addNode({
    id: 'L1',
    label: 'L1 Explore',
    role: 'explore',
    tier: 'L1',
    model: exploreCfg.model || 'opencode/hy4-flash-free',
    variant: exploreCfg.variant || 'high',
    model_spec: formatModelSpec(exploreCfg.model || 'opencode/hy4-flash-free', exploreCfg.variant || 'high'),
    max_context_hint: exploreCfg.max_context_hint ?? null,
    timeout_sec: exploreCfg.timeout_sec ?? null,
  });

  addNode({
    id: 'L2',
    label: 'L2 Coder',
    role: 'coder',
    tier: 'L2',
    model: coderCfg.model || 'opencode/deepseek-v4.1-flash-free',
    variant: coderCfg.variant || 'high',
    model_spec: formatModelSpec(coderCfg.model || 'opencode/deepseek-v4.1-flash-free', coderCfg.variant || 'high'),
    max_context_hint: coderCfg.max_context_hint ?? null,
    timeout_sec: coderCfg.timeout_sec ?? null,
    max_fix_rounds: coderCfg.max_fix_rounds ?? 2,
  });

  addNode({
    id: 'L3',
    label: 'L3 Critic',
    role: 'critic',
    tier: 'L3',
    model: criticCfg.model || 'opencode-go/glm-5.3',
    variant: criticCfg.variant || 'max',
    model_spec: formatModelSpec(criticCfg.model || 'opencode-go/glm-5.3', criticCfg.variant || 'max'),
    max_context_hint: criticCfg.max_context_hint ?? 200000,
    timeout_sec: criticCfg.timeout_sec ?? 600,
  });

  addNode({
    id: 'L4',
    label: 'L4 Review Scout',
    role: 'review_scout',
    tier: 'L4',
    model: reviewScoutCfg.model || 'opencode/muse-ember-1.1-free',
    variant: reviewScoutCfg.variant || '',
    model_spec: formatModelSpec(reviewScoutCfg.model || 'opencode/muse-ember-1.1-free', reviewScoutCfg.variant || ''),
    max_context_hint: reviewScoutCfg.max_context_hint ?? 1048576,
    timeout_sec: reviewScoutCfg.timeout_sec ?? 180,
  });

  addNode({
    id: 'Swarm',
    label: 'Swarm Pool',
    role: 'swarm',
    tier: 'SWARM',
    profile: defaultSwarmProfileName,
    max_concurrency: swarmCfg.max_concurrency ?? 4,
    model: defaultSwarmProfile.model || 'opencode-go/deepseek-v4.1-flash',
    variant: defaultSwarmProfile.variant || 'high',
    model_spec: formatModelSpec(
      defaultSwarmProfile.model || 'opencode-go/deepseek-v4.1-flash',
      defaultSwarmProfile.variant || 'high',
    ),
    max_context_hint: defaultSwarmProfile.max_context_hint ?? 1000000,
    timeout_sec: defaultSwarmProfile.timeout_sec ?? 600,
  });

  addNode({
    id: 'shell',
    label: 'Direct Shell',
    role: 'shell',
    tier: 'SHELL',
    model: '0-token fast path',
    variant: '',
    model_spec: 'Direct Shell (0 token)',
    max_context_hint: null,
    timeout_sec: null,
  });

  fallbacks.forEach((fb, idx) => {
    const level = idx + 1;
    addNode({
      id: `fallback_${level}`,
      label: `Fallback ${level}`,
      role: 'fallback',
      tier: `FB${level}`,
      name: fb.name || `fallback_${level}`,
      model: fb.model || '',
      variant: fb.variant || '',
      model_spec: formatModelSpec(fb.model || '', fb.variant || ''),
      max_context_hint: fb.max_context_hint ?? null,
      timeout_sec: fb.timeout_sec ?? null,
    });
  });

  criticFallbacks.forEach((fb, idx) => {
    const level = idx + 1;
    addNode({
      id: `critic_fallback_${level}`,
      label: `Critic FB ${level}`,
      role: 'fallback',
      tier: `CFB${level}`,
      name: fb.name || `critic_fallback_${level}`,
      model: fb.model || '',
      variant: fb.variant || '',
      model_spec: formatModelSpec(fb.model || '', fb.variant || ''),
      max_context_hint: fb.max_context_hint ?? null,
      timeout_sec: fb.timeout_sec ?? null,
    });
  });

  // Base static edges representing possible delegation paths
  const edgesMap = new Map();
  const ensureEdge = (from, to, kind) => {
    const id = `${from}->${to}`;
    if (!edgesMap.has(id)) {
      edgesMap.set(id, {
        id,
        from,
        to,
        kind,
        count: 0,
        active: false,
        active_count: 0,
        last_reason: null,
      });
    }
    return edgesMap.get(id);
  };

  ensureEdge('L0', 'L1', 'primary');
  ensureEdge('L0', 'L2', 'primary');
  ensureEdge('L0', 'L3', 'primary');
  ensureEdge('L0', 'Swarm', 'primary');
  ensureEdge('L0', 'shell', 'primary');
  ensureEdge('L1', 'L2', 'escalation');
  ensureEdge('L2', 'L3', 'review');
  if (fallbacks.length > 0) {
    ensureEdge('L1', 'fallback_1', 'fallback');
    ensureEdge('L2', 'fallback_1', 'fallback');
    ensureEdge('Swarm', 'fallback_1', 'fallback');
    for (let i = 1; i < fallbacks.length; i++) {
      ensureEdge(`fallback_${i}`, `fallback_${i + 1}`, 'fallback');
    }
  }
  if (criticFallbacks.length > 0) {
    ensureEdge('L3', 'critic_fallback_1', 'fallback');
    for (let i = 1; i < criticFallbacks.length; i++) {
      ensureEdge(`critic_fallback_${i}`, `critic_fallback_${i + 1}`, 'fallback');
    }
  }

  // Aggregate live + historical task telemetry onto nodes and edges
  const l0Node = nodesMap.get('L0');
  const swarmNode = nodesMap.get('Swarm');
  for (const task of tasks) {
    const isRunning = task.status === 'running';
    if (task.tool !== 'route_swarm_shard') {
      l0Node.total_count += 1;
      if (isRunning) {
        l0Node.active_count += 1;
        l0Node.active_tasks.push({
          id: task.id,
          tool: task.tool,
          title: task.title,
          started_at: task.started_at,
        });
      }
    }
    if (task.swarm_profile && isRunning && swarmNode) {
      swarmNode.profile = task.swarm_profile;
    }

    const pathNodes = Array.isArray(task.route_path) && task.route_path.length > 0 ? task.route_path : ['L0'];
    const visitedNodes = new Set();

    for (let i = 1; i < pathNodes.length; i++) {
      const from = pathNodes[i - 1];
      const to = pathNodes[i];
      if (!nodesMap.has(from) || !nodesMap.has(to)) continue;
      const kind =
        to.startsWith('fallback_') || to.startsWith('critic_fallback_')
          ? 'fallback'
          : from === 'L1' && to === 'L2'
            ? 'escalation'
            : to === 'L3' && from === 'L2'
              ? 'review'
              : 'primary';
      const edge = ensureEdge(from, to, kind);
      edge.count += 1;
      if (isRunning && i === pathNodes.length - 1) {
        edge.active = true;
        edge.active_count += 1;
      }
      if (kind === 'fallback' && Array.isArray(task.fallback_reasons) && task.fallback_reasons.length > 0) {
        edge.last_reason = task.fallback_reasons[task.fallback_reasons.length - 1];
      }
      visitedNodes.add(to);
    }

    for (const nodeId of visitedNodes) {
      const node = nodesMap.get(nodeId);
      if (!node) continue;
      node.total_count += 1;
      if (isRunning && task.current_tier === nodeId) {
        node.active_count += 1;
        node.active_tasks.push({
          id: task.id,
          tool: task.tool,
          title: task.title,
          started_at: task.started_at,
          model: task.current_model || node.model_spec,
        });
      }
    }

    // Track per-attempt duration and errors on the corresponding node
    const attempts = Array.isArray(task.attempts) ? task.attempts : [];
    for (const att of attempts) {
      const nodeId = att.tier_id || resolveTierNodeId(att.phase || 'implement', att.level || 0);
      const node = nodesMap.get(nodeId);
      if (!node) continue;
      if (att.ok === false && !att.skipped) {
        node.error_count += 1;
      }
      if (Number.isFinite(Number(att.duration_ms)) && Number(att.duration_ms) >= 0 && !att.skipped) {
        node.total_duration_ms += Number(att.duration_ms);
        node.completed_count += 1;
      }
    }

    // Direct shell fast path duration
    if (task.source === 'shell' && !isRunning) {
      const shellNode = nodesMap.get('shell');
      if (shellNode && Number.isFinite(Number(task.duration_ms))) {
        shellNode.total_duration_ms += Number(task.duration_ms);
        shellNode.completed_count += 1;
      }
    }
  }

  // Finalize derived node status & avg latency
  for (const node of nodesMap.values()) {
    node.avg_duration_ms =
      node.completed_count > 0 ? Math.round(node.total_duration_ms / node.completed_count) : 0;
    if (node.active_count > 0) {
      node.status = 'active';
    } else if (node.error_count > 0 && node.error_count >= node.total_count) {
      node.status = 'error';
    } else if (node.error_count > 0) {
      node.status = 'degraded';
    } else {
      node.status = 'idle';
    }
  }

  return {
    nodes: [...nodesMap.values()],
    edges: [...edgesMap.values()],
  };
}

function classifySessionKind(task) {
  if (task.tool === 'route_swarm') return 'batch';
  if (task.tool === 'route_swarm_shard') return 'shard';
  if (task.tool === 'route_workflow') return 'workflow';
  if (task.tool === 'route_review') return 'review';
  if (task.tool === 'route_explore') return 'explore';
  if (task.tool === 'route_implement') return 'implement';
  if (task.tool === 'route_verify') return task.source === 'shell' ? 'shell' : 'verify';
  return 'task';
}

/**
 * Builds the dynamic session-to-session topology graph:
 * - Always includes all active (running) sessions and their batches/shards.
 * - Includes the most recent completed batch (all shards) and up to 8 recent
 *   top-level sessions (rendered dimmed in the UI for post-run inspection).
 * - Strong solid edges: L0 dispatch, Swarm batch -> shards fan-out,
 *   parent_task_id -> child review, and primary -> fallback takeover.
 * - Dashed edges: lightweight workspace+time-window relay (L1 -> L2 -> L3).
 */
export function buildSessionTopology(tasks = []) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return {
      empty: true,
      active_count: 0,
      recent_count: 0,
      nodes: [],
      edges: [],
    };
  }

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const selectedIds = new Set();

  // 1. All running / paused tasks + their parent/batch peers
  const activeBatchIds = new Set();
  for (const t of tasks) {
    if (t.status === 'running' || t.status === 'paused_for_orchestrator') {
      selectedIds.add(t.id);
      if (t.batch_id) activeBatchIds.add(t.batch_id);
      if (t.parent_task_id && byId.has(t.parent_task_id)) {
        selectedIds.add(t.parent_task_id);
      }
    }
  }

  // 2. Include all shards belonging to active batches
  for (const t of tasks) {
    if (t.batch_id && activeBatchIds.has(t.batch_id)) {
      selectedIds.add(t.id);
    }
  }

  // 3. Include the most recent completed Swarm batch (with all its shards), the
  // most recent completed workflow, + up to 8 recent top-level sessions
  const sortedByStartDesc = [...tasks].sort((a, b) =>
    String(b.started_at || '').localeCompare(String(a.started_at || '')),
  );

  let latestCompletedBatchId = null;
  let latestCompletedWorkflowId = null;
  let recentTopCount = 0;
  for (const t of sortedByStartDesc) {
    if (t.tool === 'route_swarm_shard') continue;
    // Workflow child stage tasks are anchored to their workflow root below.
    if (t.workflow_id && t.tool !== 'route_workflow') continue;
    if (t.status !== 'running' && t.status !== 'paused_for_orchestrator') {
      if (t.tool === 'route_swarm' && !latestCompletedBatchId && !activeBatchIds.has(t.batch_id || t.id)) {
        latestCompletedBatchId = t.batch_id || t.id;
        selectedIds.add(t.id);
        recentTopCount += 1;
        continue;
      }
      if (t.tool === 'route_workflow' && !latestCompletedWorkflowId) {
        latestCompletedWorkflowId = t.workflow_id || t.id;
        selectedIds.add(t.id);
        recentTopCount += 1;
        continue;
      }
      if (recentTopCount < 8) {
        selectedIds.add(t.id);
        recentTopCount += 1;
      }
    }
  }

  if (latestCompletedBatchId) {
    for (const t of tasks) {
      if (t.batch_id === latestCompletedBatchId) {
        selectedIds.add(t.id);
      }
    }
  }

  // 4. Anchor workflow stage children to their workflow root (in both directions)
  // so long/resumed workflows never lose early stage nodes to the recent window.
  const workflowTasks = tasks.filter((t) => t.tool === 'route_workflow');
  for (const wf of workflowTasks) {
    if (!selectedIds.has(wf.id)) continue;
    const wfKeys = new Set([wf.id, wf.workflow_id].filter(Boolean));
    for (const t of tasks) {
      if (t.id === wf.id) continue;
      if ((t.workflow_id && wfKeys.has(t.workflow_id)) || t.parent_task_id === wf.id) {
        selectedIds.add(t.id);
      }
    }
  }
  for (const t of tasks) {
    if (!selectedIds.has(t.id) || !t.workflow_id) continue;
    if (t.tool === 'route_workflow' && t.workflow_id === t.id) continue;
    for (const wf of workflowTasks) {
      if (wf.workflow_id === t.workflow_id || wf.id === t.workflow_id) {
        selectedIds.add(wf.id);
        if (wf.workflow_id) {
          for (const sib of tasks) {
            if (sib.id === wf.id) continue;
            if (
              (sib.workflow_id && (sib.workflow_id === wf.workflow_id || sib.workflow_id === wf.id)) ||
              sib.parent_task_id === wf.id
            ) {
              selectedIds.add(sib.id);
            }
          }
        }
      }
    }
  }
  if (latestCompletedWorkflowId) {
    // Already anchored above; retained for clarity when workflow roots use a custom workflow_id.
  }

  // 5. Pull in explicit parent/child review links for any selected session
  for (const t of tasks) {
    if (t.parent_task_id && (selectedIds.has(t.parent_task_id) || selectedIds.has(t.id))) {
      if (byId.has(t.parent_task_id)) selectedIds.add(t.parent_task_id);
      selectedIds.add(t.id);
    }
  }

  const visibleTasks = tasks
    .filter((t) => selectedIds.has(t.id))
    .sort((a, b) => String(a.started_at || '').localeCompare(String(b.started_at || '')));

  const activeCount = visibleTasks.filter((t) => t.status === 'running').length;
  const nodes = [
    {
      id: 'L0',
      task_id: null,
      kind: 'orchestrator',
      label: 'L0 Orchestrator',
      tier: 'L0',
      status: activeCount > 0 ? 'running' : 'idle',
      is_live: activeCount > 0,
      active_count: activeCount,
      total_visible: visibleTasks.length,
    },
  ];

  const edges = [];
  const edgeKeys = new Set();
  const pushEdge = (edge) => {
    const key = `${edge.from}->${edge.to}:${edge.kind}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ id: key, ...edge });
  };

  const visibleIds = new Set(visibleTasks.map((t) => t.id));
  const batchHubByBatchId = new Map();
  const workflowNodeIdByKey = new Map();
  const workflowStageCounts = new Map();
  for (const t of visibleTasks) {
    if (t.tool === 'route_swarm') {
      batchHubByBatchId.set(t.batch_id || t.id, t.id);
    }
    if (t.tool === 'route_workflow') {
      if (t.workflow_id) workflowNodeIdByKey.set(t.workflow_id, t.id);
      workflowNodeIdByKey.set(t.id, t.id);
    }
  }
  for (const t of visibleTasks) {
    const kind = classifySessionKind(t);
    if (kind === 'workflow' || !t.workflow_id) continue;
    const wfNodeId = workflowNodeIdByKey.get(t.workflow_id);
    if (wfNodeId) workflowStageCounts.set(wfNodeId, (workflowStageCounts.get(wfNodeId) || 0) + 1);
  }

  for (const t of visibleTasks) {
    const kind = classifySessionKind(t);
    const isLive = t.status === 'running';
    nodes.push({
      id: t.id,
      task_id: t.id,
      kind,
      tool: t.tool,
      label: t.shard_id ? `${t.shard_id}` : t.title,
      title: t.title,
      tier: t.current_tier || (kind === 'review' ? 'L3' : kind === 'explore' ? 'L1' : kind === 'implement' ? 'L2' : kind === 'batch' || kind === 'shard' ? 'SWARM' : kind === 'workflow' ? 'L0' : 'SHELL'),
      model: t.model_used || t.current_model || (t.source === 'shell' ? 'Direct Shell' : ''),
      status: t.status,
      is_live: isLive,
      started_at: t.started_at,
      duration_ms: t.duration_ms || 0,
      workspace_dir: t.workspace_dir || '',
      batch_id: t.batch_id || null,
      shard_id: t.shard_id || null,
      parent_task_id: t.parent_task_id || null,
      verdict: t.verdict || t.review?.verdict || null,
      fallback_level: Number(t.fallback_level) || 0,
      modified_count: Array.isArray(t.modified_files) ? t.modified_files.length : 0,
      swarm_mode: t.swarm_mode || null,
      swarm_profile: t.swarm_profile || null,
      total_shards: t.total_shards ?? null,
      succeeded_shards: t.succeeded_shards ?? null,
      failed_shards: t.failed_shards ?? null,
      merge_status: t.merge_status || null,
      workflow_id: t.workflow_id || null,
      stage_id: t.stage_id || null,
      workflow_state: t.workflow_state || null,
      blackboard_id: t.blackboard_id || null,
      blackboard_summary: t.blackboard_summary || null,
      stage_count: kind === 'workflow' ? workflowStageCounts.get(t.id) || 0 : null,
    });

    // Strong solid edges
    const workflowParentId =
      t.workflow_id && !(kind === 'workflow' && t.workflow_id === t.id)
        ? workflowNodeIdByKey.get(t.workflow_id)
        : null;
    const resolvedWorkflowParentId =
      workflowParentId && workflowParentId !== t.id && visibleIds.has(workflowParentId)
        ? workflowParentId
        : null;
    if (t.tool === 'route_swarm_shard') {
      const parentId = (t.parent_task_id && visibleIds.has(t.parent_task_id))
        ? t.parent_task_id
        : (t.batch_id && batchHubByBatchId.get(t.batch_id)) || 'L0';
      pushEdge({
        from: parentId,
        to: t.id,
        kind: 'fanout',
        style: 'solid',
        active: isLive,
        label: t.merge_status === 'conflict' ? 'conflict' : t.swarm_profile || '',
      });
    } else if (resolvedWorkflowParentId) {
      pushEdge({
        from: resolvedWorkflowParentId,
        to: t.id,
        kind: 'workflow_stage',
        style: 'solid',
        active: isLive,
        label: t.stage_id || t.tool || '',
      });
    } else if (t.parent_task_id && visibleIds.has(t.parent_task_id)) {
      pushEdge({
        from: t.parent_task_id,
        to: t.id,
        kind: t.tool === 'route_review' ? 'review_chain' : 'child',
        style: 'solid',
        active: isLive,
        label: t.tool === 'route_review' ? 'auto review' : 'child',
      });
    } else {
      pushEdge({
        from: 'L0',
        to: t.id,
        kind: 'dispatch',
        style: 'solid',
        active: isLive,
        label: '',
      });
    }

    // Explicit fallback takeover node when fallback_level > 0 or fallback attempt recorded
    const fbAttempts = Array.isArray(t.attempts)
      ? t.attempts.filter((a) => Number(a.level) > 0 && !a.skipped)
      : [];
    if (Number(t.fallback_level) > 0 || fbAttempts.length > 0) {
      const lastFb = fbAttempts[fbAttempts.length - 1];
      const fbNodeId = `${t.id}::fb`;
      const fbLevel = Number(t.fallback_level) || Number(lastFb?.level) || 1;
      const fbModel = lastFb?.model || t.model_used || t.current_model || '';
      const fbLive = isLive && String(t.current_tier || '').includes('fallback');
      nodes.push({
        id: fbNodeId,
        task_id: t.id,
        kind: 'fallback',
        tool: t.tool,
        label: `Fallback L${fbLevel}`,
        title: t.fallback_reasons?.[t.fallback_reasons.length - 1] || `Fallback takeover for ${t.title}`,
        tier: `FB${fbLevel}`,
        model: fbModel,
        status: t.status,
        is_live: fbLive,
        started_at: lastFb?.started_at || t.updated_at || t.started_at,
        duration_ms: lastFb?.duration_ms || 0,
        parent_task_id: t.id,
        fallback_level: fbLevel,
      });
      pushEdge({
        from: t.id,
        to: fbNodeId,
        kind: 'fallback',
        style: 'solid',
        active: fbLive,
        label: `FB L${fbLevel}`,
      });
    }
  }

  // Lightweight inferred dashed relay edges within same workspace_dir & 15-minute window
  const RELAY_WINDOW_MS = 15 * 60 * 1000;
  const topLevelChrono = visibleTasks.filter((t) => t.tool !== 'route_swarm_shard' && t.workspace_dir);
  for (let i = 0; i < topLevelChrono.length; i++) {
    const cur = topLevelChrono[i];
    const curTime = Date.parse(cur.started_at || '');
    if (!Number.isFinite(curTime)) continue;
    // Skip if already explicitly linked to a parent
    if (cur.parent_task_id && visibleIds.has(cur.parent_task_id)) continue;

    // Look back for the closest preceding stage in the same workspace
    let prevMatch = null;
    for (let j = i - 1; j >= 0; j--) {
      const prev = topLevelChrono[j];
      if (prev.workspace_dir !== cur.workspace_dir) continue;
      const prevTime = Date.parse(prev.started_at || '');
      if (!Number.isFinite(prevTime) || curTime - prevTime > RELAY_WINDOW_MS) break;

      const isExploreToImpl =
        prev.tool === 'route_explore' && (cur.tool === 'route_implement' || cur.tool === 'route_swarm');
      const isImplToReview =
        (prev.tool === 'route_implement' || prev.tool === 'route_swarm') && cur.tool === 'route_review';
      const isExploreToReview = prev.tool === 'route_explore' && cur.tool === 'route_review';

      if (isExploreToImpl || isImplToReview || isExploreToReview) {
        prevMatch = prev;
        break;
      }
    }
    if (prevMatch) {
      pushEdge({
        from: prevMatch.id,
        to: cur.id,
        kind: 'relay',
        style: 'dashed',
        active: cur.status === 'running',
        label: 'relay',
      });
    }
  }

  return {
    empty: false,
    active_count: activeCount,
    recent_count: visibleTasks.length - activeCount,
    nodes,
    edges,
  };
}

export function computeMetrics(tasks = []) {
  const total = tasks.length;
  let running = 0;
  let succeeded = 0;
  let failed = 0;
  let fallbackUsed = 0;
  let shellFastPath = 0;
  let totalDurationMs = 0;
  let completedCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalReasoningTokens = 0;
  let workflowsTotal = 0;
  let workflowsPaused = 0;
  const blackboardSummaries = new Map();

  for (const t of tasks) {
    if (t.status === 'running') {
      running += 1;
    } else {
      completedCount += 1;
      if (Number.isFinite(Number(t.duration_ms))) totalDurationMs += Number(t.duration_ms);
      if (t.status === 'ok' || t.status === 'passed' || t.status === 'diagnosed') {
        succeeded += 1;
      } else {
        failed += 1;
      }
    }
    if (t.tool === 'route_workflow') {
      workflowsTotal += 1;
      if (t.status === 'paused_for_orchestrator') workflowsPaused += 1;
    }
    if (Number(t.fallback_level) > 0) fallbackUsed += 1;
    if (t.source === 'shell') shellFastPath += 1;
    if (t.tokens && typeof t.tokens === 'object') {
      totalInputTokens += Number(t.tokens.input) || 0;
      totalOutputTokens += Number(t.tokens.output) || 0;
      totalReasoningTokens += Number(t.tokens.reasoning) || 0;
    }
    const summary = t.blackboard_summary;
    if (summary && typeof summary === 'object' && !Array.isArray(summary)) {
      const scopeId = t.blackboard_id || summary.scope_id;
      if (scopeId) {
        const prev = blackboardSummaries.get(scopeId);
        if (
          !prev ||
          String(summary.latest_updated_at || '') > String(prev.latest_updated_at || '')
        ) {
          blackboardSummaries.set(scopeId, summary);
        }
      }
    }
  }

  let activeBlackboards = 0;
  let openBlockers = 0;
  let contractChanges = 0;
  for (const summary of blackboardSummaries.values()) {
    if (summary.archived === false) activeBlackboards += 1;
    openBlockers += Number(summary.open_blockers) || 0;
    contractChanges += Number(summary.contract_count) || 0;
  }

  return {
    total_tasks: total,
    running_tasks: running,
    succeeded_tasks: succeeded,
    failed_tasks: failed,
    success_rate: completedCount > 0 ? Math.round((succeeded / completedCount) * 100) : 100,
    fallback_count: fallbackUsed,
    shell_fast_path_count: shellFastPath,
    avg_duration_ms: completedCount > 0 ? Math.round(totalDurationMs / completedCount) : 0,
    tokens: {
      input: totalInputTokens,
      output: totalOutputTokens,
      reasoning: totalReasoningTokens,
    },
    workflows_total: workflowsTotal,
    workflows_paused: workflowsPaused,
    active_blackboards: activeBlackboards,
    open_blockers: openBlockers,
    contract_changes: contractChanges,
  };
}

/**
 * Creates a live delegation state store with optional atomic disk persistence.
 */
export function createStateStore(options = {}) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);

  const maxTasks = Number(options.maxTasks) > 0 ? Math.floor(Number(options.maxTasks)) : DEFAULT_MAX_TASKS;
  const persist = options.persist !== false;
  let logDir = options.logDir ? path.resolve(expandHome(options.logDir)) : null;

  /** @type {Map<string, object>} */
  const tasksMap = new Map();
  /** @type {Map<string, string>} */
  const clearedTaskMarkers = new Map();

  function getStateFilePath(overrideLogDir) {
    const dir = overrideLogDir ? path.resolve(expandHome(overrideLogDir)) : logDir;
    if (!dir) return null;
    return path.join(dir, STATE_FILENAME);
  }

  function loadFromDisk(overrideLogDir) {
    if (!persist) return;
    const filePath = getStateFilePath(overrideLogDir);
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.tasks)) return;
      for (const diskTask of parsed.tasks) {
        if (!diskTask || typeof diskTask.id !== 'string') continue;
        const existing = tasksMap.get(diskTask.id);
        if (
          existing?.status === 'running' &&
          diskTask.status === 'paused_for_orchestrator' &&
          !diskTask.updated_at
        ) {
          // Never revert a freshly reopened running task to paused without a newer timestamp.
          continue;
        }
        const allowDiskOverwrite =
          !existing ||
          !diskTask.updated_at ||
          !existing.updated_at ||
          (diskTask.status === 'paused_for_orchestrator' && existing.status === 'running'
            ? diskTask.updated_at > existing.updated_at
            : diskTask.updated_at >= existing.updated_at);
        if (allowDiskOverwrite) {
          tasksMap.set(diskTask.id, diskTask);
        }
      }
      trimTasks();
    } catch {
      // ignore corrupted/concurrently replaced state file
    }
  }

  function trimTasks() {
    if (tasksMap.size <= maxTasks) return;
    const sorted = [...tasksMap.values()].sort((a, b) => {
      if (a.status === 'running' && b.status !== 'running') return -1;
      if (b.status === 'running' && a.status !== 'running') return 1;
      return String(b.started_at || '').localeCompare(String(a.started_at || ''));
    });
    tasksMap.clear();
    for (const t of sorted.slice(0, maxTasks)) {
      tasksMap.set(t.id, t);
    }
  }

  function saveToDisk(overrideLogDir, opts = {}) {
    if (!persist) return;
    const filePath = getStateFilePath(overrideLogDir);
    if (!filePath) return;
    const force = Boolean(opts?.force);
    const lockPath = `${filePath}.lock`;
    let lockAcquired = false;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      lockAcquired = acquireStateLock(lockPath);
      if (!lockAcquired) return;
      // Merge tasks persisted by other processes before overwriting so concurrent
      // router processes do not drop each other's task history.
      try {
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.tasks)) {
            for (const diskTask of parsed.tasks) {
              if (!diskTask || typeof diskTask.id !== 'string') continue;
              const clearedAt = clearedTaskMarkers.get(diskTask.id);
              if (clearedAt !== undefined && String(diskTask.updated_at || '') <= clearedAt) {
                continue;
              }
              const existing = tasksMap.get(diskTask.id);
              const diskCancelled = diskTask.status === 'cancelled';
              const memCancelled = existing?.status === 'cancelled';
              if (diskCancelled && existing && !memCancelled && !force) {
                if (
                  diskTask.updated_at &&
                  (!existing.updated_at || diskTask.updated_at >= existing.updated_at)
                ) {
                  tasksMap.set(diskTask.id, diskTask);
                } else {
                  tasksMap.set(diskTask.id, {
                    ...existing,
                    status: 'cancelled',
                    cancel_reason: diskTask.cancel_reason ?? existing.cancel_reason ?? null,
                    finished_at: diskTask.finished_at ?? existing.finished_at ?? null,
                    child_pid: null,
                    child_pgid: null,
                    child_start_time: null,
                  });
                }
                clearedTaskMarkers.delete(diskTask.id);
                continue;
              }
              if (memCancelled && !diskCancelled && !force) {
                // Preserve local cancelled state against stale non-cancelled disk data.
                continue;
              }
              if (
                existing?.status === 'running' &&
                diskTask.status === 'paused_for_orchestrator' &&
                (!diskTask.updated_at ||
                  (existing.updated_at && diskTask.updated_at <= existing.updated_at))
              ) {
                // A reopened task (running, newer updated_at) must not be reverted to paused.
                continue;
              }
              if (
                !existing ||
                (diskTask.updated_at &&
                  (!existing.updated_at ||
                    (diskTask.status === 'paused_for_orchestrator' && existing.status === 'running'
                      ? diskTask.updated_at > existing.updated_at
                      : diskTask.updated_at >= existing.updated_at)))
              ) {
                tasksMap.set(diskTask.id, diskTask);
                clearedTaskMarkers.delete(diskTask.id);
              }
            }
            trimTasks();
          }
        }
      } catch {
        // ignore corrupted/concurrently replaced state file
      }
      const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      const payload = {
        updated_at: new Date().toISOString(),
        tasks: getTasks({ skipDiskLoad: true }),
      };
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      // non-fatal: never break router execution because of dashboard persistence
    } finally {
      if (lockAcquired) {
        try {
          fs.rmSync(lockPath, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  function emitChange(eventType, task) {
    emitter.emit('update', {
      type: eventType,
      task: task ? { ...task } : null,
      timestamp: new Date().toISOString(),
    });
  }

  function setLogDir(dir) {
    if (dir && typeof dir === 'string') {
      const resolved = path.resolve(expandHome(dir));
      if (resolved !== logDir) {
        logDir = resolved;
        loadFromDisk(resolved);
      }
    }
  }

  function normalizeSummary(value) {
    if (value === null || value === undefined) return null;
    const trimmed = String(value).trim();
    return trimmed.length > 4000 ? trimmed.slice(0, 4000) : trimmed;
  }

  function normalizeProgress(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return { ...value };
  }

  function normalizeNullableString(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  function normalizeWorkflowState(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    let clone;
    try {
      clone = structuredClone(value);
    } catch {
      clone = JSON.parse(JSON.stringify(value));
    }
    const rawMaxReworks = clone.max_total_reworks;
    const maxReworks =
      rawMaxReworks === null || rawMaxReworks === undefined || rawMaxReworks === ''
        ? null
        : Number(rawMaxReworks);
    return {
      ...clone,
      workflow_id: clone.workflow_id ?? null,
      title: clone.title ?? null,
      goal: clone.goal ?? null,
      status: clone.status ?? null,
      pause_reason: clone.pause_reason ?? null,
      paused_stage_ids: Array.isArray(clone.paused_stage_ids) ? [...clone.paused_stage_ids] : [],
      total_reworks: Number(clone.total_reworks) || 0,
      max_total_reworks: maxReworks !== null && Number.isFinite(maxReworks) ? maxReworks : null,
      stages: Array.isArray(clone.stages) ? structuredClone(clone.stages) : [],
    };
  }

  function normalizeBlackboardSummary(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    let clone;
    try {
      clone = structuredClone(value);
    } catch {
      clone = JSON.parse(JSON.stringify(value));
    }
    const rawCounts =
      clone.counts && typeof clone.counts === 'object' && !Array.isArray(clone.counts)
        ? clone.counts
        : {};
    return {
      ...clone,
      scope_id: clone.scope_id ?? null,
      archived: Boolean(clone.archived),
      total_entries: Number(clone.total_entries) || 0,
      counts: {
        finding: Number(rawCounts.finding) || 0,
        contract: Number(rawCounts.contract) || 0,
        review: Number(rawCounts.review) || 0,
        blocker: Number(rawCounts.blocker) || 0,
      },
      open_blockers: Number(clone.open_blockers) || 0,
      fatal_blockers: Number(clone.fatal_blockers) || 0,
      contract_count: Number(clone.contract_count) || 0,
      orchestrator_count: Number(clone.orchestrator_count) || 0,
      latest_updated_at: clone.latest_updated_at ?? null,
      highlights: Array.isArray(clone.highlights) ? [...clone.highlights] : [],
    };
  }

  function startTask(info = {}) {
    if (info.log_dir) setLogDir(info.log_dir);
    const id = info.id || generateTaskId(info.tool);
    const nowIso = info.started_at || new Date().toISOString();
    const initialTier =
      info.initial_tier ||
      (info.tool === 'route_explore'
        ? 'L1'
        : info.tool === 'route_implement'
          ? 'L2'
          : info.tool === 'route_review'
            ? 'L3'
            : info.tool === 'route_swarm' || info.tool === 'route_swarm_shard'
              ? 'Swarm'
              : info.tool === 'route_workflow'
                ? 'L0'
                : 'shell');
    const routePath = ['L0'];
    if (initialTier && initialTier !== 'L0') routePath.push(initialTier);

    const task = {
      id,
      tool: info.tool || 'route_implement',
      title: info.title || summarizeTitle(info.tool, info.input),
      status: 'running',
      started_at: nowIso,
      updated_at: nowIso,
      finished_at: null,
      duration_ms: 0,
      workspace_dir: info.workspace_dir || '',
      current_tier: initialTier,
      current_model: info.initial_model || null,
      model_used: null,
      fallback_level: 0,
      fallback_reasons: [],
      route_path: routePath,
      attempts: [],
      allowed_files: Array.isArray(info.allowed_files) ? info.allowed_files : [],
      target_paths: Array.isArray(info.target_paths) ? info.target_paths : [],
      verify_command: info.verify_command || null,
      modified_files: [],
      git_diff_stat: '',
      verify_exit_code: null,
      verify_errors: '',
      escalated: false,
      source: null,
      session_id: typeof info.session_id === 'string' ? info.session_id : null,
      summary: normalizeSummary(info.summary),
      progress: normalizeProgress(info.progress),
      error: typeof info.error === 'string' ? info.error : null,
      async: Boolean(info.async),
      owner_pid:
        info.owner_pid !== undefined && info.owner_pid !== null && Number.isFinite(Number(info.owner_pid))
          ? Number(info.owner_pid)
          : process.pid,
      child_pid:
        info.child_pid !== undefined && info.child_pid !== null && Number.isFinite(Number(info.child_pid))
          ? Number(info.child_pid)
          : null,
      child_pgid:
        info.child_pgid !== undefined && info.child_pgid !== null && Number.isFinite(Number(info.child_pgid))
          ? Number(info.child_pgid)
          : null,
      child_start_time:
        typeof info.child_start_time === 'string' && info.child_start_time.trim()
          ? info.child_start_time.trim()
          : null,
      cancel_reason: typeof info.cancel_reason === 'string' ? info.cancel_reason : null,
      log_path: null,
      batch_id: info.batch_id || null,
      shard_id: info.shard_id || null,
      parent_task_id: info.parent_task_id || null,
      verdict: info.verdict || null,
      review_mode: info.review_mode || null,
      review: null,
      swarm_mode: info.swarm_mode || null,
      swarm_profile: info.swarm_profile || null,
      total_shards: info.total_shards ?? null,
      succeeded_shards: null,
      failed_shards: null,
      merge_status: null,
      patch_path: null,
      workflow_id: normalizeNullableString(info.workflow_id),
      stage_id: normalizeNullableString(info.stage_id),
      workflow_state: normalizeWorkflowState(info.workflow_state),
      blackboard_id: normalizeNullableString(info.blackboard_id),
      blackboard_summary: normalizeBlackboardSummary(info.blackboard_summary),
      tokens: { input: 0, output: 0, reasoning: 0 },
    };

    tasksMap.set(id, task);
    clearedTaskMarkers.delete(id);
    trimTasks();
    saveToDisk();
    emitChange('task_started', task);
    return task;
  }

  function markAttemptStart(taskId, attemptInfo = {}) {
    const task = tasksMap.get(taskId);
    if (!task) return null;
    const nowIso = new Date().toISOString();
    const tierId = attemptInfo.tier_id || resolveTierNodeId(attemptInfo.phase || 'implement', attemptInfo.level || 0);
    task.current_tier = tierId;
    task.current_model = attemptInfo.model || task.current_model;
    task.updated_at = nowIso;
    if (!task.route_path.includes(tierId)) {
      task.route_path.push(tierId);
    }
    const entry = {
      index: task.attempts.length + 1,
      tier_id: tierId,
      level: Number(attemptInfo.level) || 0,
      name: attemptInfo.name || tierId,
      phase: attemptInfo.phase || 'implement',
      model: attemptInfo.model || '',
      status: 'running',
      started_at: nowIso,
      duration_ms: 0,
      ok: null,
      skipped: false,
      classification: null,
      reason: null,
      tokens: null,
    };
    task.attempts.push(entry);
    saveToDisk();
    emitChange('attempt_started', task);
    return entry;
  }

  function markAttemptEnd(taskId, resultInfo = {}) {
    const task = tasksMap.get(taskId);
    if (!task) return null;
    const nowIso = new Date().toISOString();
    task.updated_at = nowIso;
    const tierId = resultInfo.tier_id || resolveTierNodeId(resultInfo.phase || 'implement', resultInfo.level || 0);

    let entry = [...task.attempts].reverse().find((a) => a.status === 'running' && a.tier_id === tierId);
    if (!entry) {
      if (!task.route_path.includes(tierId)) task.route_path.push(tierId);
      entry = {
        index: task.attempts.length + 1,
        tier_id: tierId,
        level: Number(resultInfo.level) || 0,
        name: resultInfo.name || tierId,
        phase: resultInfo.phase || 'implement',
        model: resultInfo.model || '',
        started_at: nowIso,
      };
      task.attempts.push(entry);
    }

    entry.status = resultInfo.skipped ? 'skipped' : resultInfo.ok ? 'ok' : 'failed';
    entry.ok = Boolean(resultInfo.ok);
    entry.skipped = Boolean(resultInfo.skipped);
    entry.classification = resultInfo.classification || null;
    entry.reason = resultInfo.reason || null;
    entry.duration_ms = Number(resultInfo.duration_ms) || 0;
    entry.exit_code = resultInfo.exit_code ?? null;
    entry.timed_out = Boolean(resultInfo.timed_out);
    if (resultInfo.tokens) entry.tokens = resultInfo.tokens;
    if (resultInfo.model) entry.model = resultInfo.model;

    if (Array.isArray(resultInfo.fallback_reasons)) {
      task.fallback_reasons = [...resultInfo.fallback_reasons];
    }

    saveToDisk();
    emitChange('attempt_finished', task);
    return entry;
  }

  function finishTask(taskId, finalInfo = {}, opts = {}) {
    let task = tasksMap.get(taskId);
    if (!task) return null;
    loadFromDisk();
    task = tasksMap.get(taskId) || task;
    const force = Boolean(opts?.force);
    if (!force && TERMINAL_STATUSES.has(task.status)) {
      // Preserve terminal status (especially cross-process cancelled) and cancel_reason.
      emitChange('task_finished', task);
      return task;
    }
    const nowIso = finalInfo.finished_at || new Date().toISOString();
    task.status = finalInfo.status || 'ok';
    task.finished_at = nowIso;
    task.updated_at = nowIso;
    task.duration_ms = Number(finalInfo.duration_ms) || 0;
    task.model_used = finalInfo.model_used ?? task.current_model;
    task.fallback_level = Number(finalInfo.fallback_level) || 0;
    task.fallback_reasons = Array.isArray(finalInfo.fallback_reasons) ? [...finalInfo.fallback_reasons] : task.fallback_reasons;
    task.modified_files = Array.isArray(finalInfo.modified_files) ? [...finalInfo.modified_files] : task.modified_files;
    task.git_diff_stat = typeof finalInfo.git_diff_stat === 'string' ? finalInfo.git_diff_stat : task.git_diff_stat;
    task.verify_exit_code = finalInfo.verify_exit_code !== undefined ? finalInfo.verify_exit_code : task.verify_exit_code;
    task.verify_errors = typeof finalInfo.verify_errors === 'string' ? finalInfo.verify_errors : task.verify_errors;
    task.escalated = Boolean(finalInfo.escalated);
    task.source = finalInfo.source ?? task.source;
    if (finalInfo.summary !== undefined) {
      task.summary = normalizeSummary(finalInfo.summary);
    }
    if (finalInfo.session_id !== undefined) {
      task.session_id = typeof finalInfo.session_id === 'string' ? finalInfo.session_id : null;
    }
    if (finalInfo.progress !== undefined) {
      task.progress = normalizeProgress(finalInfo.progress);
    }
    if (finalInfo.error !== undefined) {
      task.error = typeof finalInfo.error === 'string' ? finalInfo.error : null;
    }
    if (finalInfo.async !== undefined) {
      task.async = Boolean(finalInfo.async);
    }
    if (typeof finalInfo.tool === 'string' && finalInfo.tool) {
      task.tool = finalInfo.tool;
    }
    task.log_path = finalInfo.log_path ?? task.log_path;
    task.timed_out = Boolean(finalInfo.timed_out);
    if (finalInfo.cancel_reason !== undefined) {
      task.cancel_reason =
        typeof finalInfo.cancel_reason === 'string' && finalInfo.cancel_reason
          ? finalInfo.cancel_reason
          : null;
    }
    task.child_pid = null;
    task.child_pgid = null;
    task.child_start_time = null;
    if (finalInfo.verdict !== undefined) task.verdict = finalInfo.verdict;
    if (finalInfo.review !== undefined) task.review = finalInfo.review;
    if (finalInfo.succeeded_shards !== undefined) task.succeeded_shards = finalInfo.succeeded_shards;
    if (finalInfo.failed_shards !== undefined) task.failed_shards = finalInfo.failed_shards;
    if (finalInfo.merge_status !== undefined) task.merge_status = finalInfo.merge_status;
    if (finalInfo.patch_path !== undefined) task.patch_path = finalInfo.patch_path;
    if (finalInfo.workflow_id !== undefined) {
      task.workflow_id = normalizeNullableString(finalInfo.workflow_id);
    }
    if (finalInfo.stage_id !== undefined) {
      task.stage_id = normalizeNullableString(finalInfo.stage_id);
    }
    if (finalInfo.workflow_state !== undefined) {
      task.workflow_state = normalizeWorkflowState(finalInfo.workflow_state);
    }
    if (finalInfo.blackboard_id !== undefined) {
      task.blackboard_id = normalizeNullableString(finalInfo.blackboard_id);
    }
    if (finalInfo.blackboard_summary !== undefined) {
      task.blackboard_summary = normalizeBlackboardSummary(finalInfo.blackboard_summary);
    }

    // Aggregate tokens across all attempts
    const agg = { input: 0, output: 0, reasoning: 0 };
    for (const att of task.attempts) {
      if (att.tokens && typeof att.tokens === 'object') {
        agg.input += Number(att.tokens.input) || 0;
        agg.output += Number(att.tokens.output) || 0;
        agg.reasoning += Number(att.tokens.reasoning) || 0;
      }
    }
    task.tokens = agg;

    saveToDisk(undefined, { force });
    const settledTask = tasksMap.get(taskId) || task;
    emitChange('task_finished', settledTask);
    return settledTask;
  }

  function updateTask(taskId, patch = {}) {
    const task = tasksMap.get(taskId);
    if (!task || !patch || typeof patch !== 'object') return null;
    const nowIso = new Date().toISOString();

    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (key === 'summary') {
        task.summary = normalizeSummary(value);
      } else if (key === 'progress') {
        task.progress = normalizeProgress(value);
      } else if (key === 'modified_files') {
        task.modified_files = Array.isArray(value) ? [...value] : [];
      } else if (key === 'session_id') {
        task.session_id = typeof value === 'string' ? value : null;
      } else if (key === 'error') {
        task.error = typeof value === 'string' ? value : null;
      } else if (key === 'async') {
        task.async = Boolean(value);
      } else if (key === 'tool') {
        if (typeof value === 'string' && value) task.tool = value;
      } else if (key === 'workflow_id' || key === 'stage_id' || key === 'blackboard_id') {
        task[key] = normalizeNullableString(value);
      } else if (key === 'workflow_state') {
        task.workflow_state = normalizeWorkflowState(value);
      } else if (key === 'blackboard_summary') {
        task.blackboard_summary = normalizeBlackboardSummary(value);
      } else if (key === 'id' || key === 'updated_at') {
        continue;
      } else {
        task[key] = value;
      }
    }

    task.updated_at = nowIso;
    saveToDisk();
    emitChange('task_updated', task);
    return task;
  }

  function reopenTask(taskId, patch = {}) {
    loadFromDisk();
    const task = tasksMap.get(taskId);
    if (!task) return null;
    if (task.status !== 'paused_for_orchestrator') {
      return null;
    }
    // Strictly verify the current persisted disk status as well.
    if (persist) {
      const filePath = getStateFilePath();
      if (filePath) {
        try {
          if (fs.existsSync(filePath)) {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (parsed && Array.isArray(parsed.tasks)) {
              const diskTask = parsed.tasks.find((t) => t && t.id === taskId);
              if (diskTask && diskTask.status !== 'paused_for_orchestrator') {
                return null;
              }
            }
          }
        } catch {
          /* fall back to in-memory status if disk is temporarily unreadable */
        }
      }
    }
    const prevUpdatedMs = Date.parse(task.updated_at || '');
    let nowMs = Date.now();
    if (Number.isFinite(prevUpdatedMs) && nowMs <= prevUpdatedMs) {
      nowMs = prevUpdatedMs + 1;
    }
    const nowIso = new Date(nowMs).toISOString();
    const safePatch = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    const allowed = new Set([
      'workflow_state',
      'blackboard_summary',
      'blackboard_id',
      'workflow_id',
      'stage_id',
      'owner_pid',
      'summary',
      'progress',
    ]);
    for (const [key, value] of Object.entries(safePatch)) {
      if (value === undefined || !allowed.has(key)) continue;
      if (key === 'workflow_state') {
        task.workflow_state = normalizeWorkflowState(value);
      } else if (key === 'blackboard_summary') {
        task.blackboard_summary = normalizeBlackboardSummary(value);
      } else if (key === 'blackboard_id' || key === 'workflow_id' || key === 'stage_id') {
        task[key] = normalizeNullableString(value);
      } else if (key === 'owner_pid') {
        task.owner_pid =
          value !== null && value !== '' && Number.isFinite(Number(value)) && Number(value) > 0
            ? Math.floor(Number(value))
            : null;
      } else if (key === 'summary') {
        task.summary = normalizeSummary(value);
      } else if (key === 'progress') {
        task.progress = normalizeProgress(value);
      }
    }
    task.status = 'running';
    task.finished_at = null;
    task.updated_at = nowIso;
    clearedTaskMarkers.delete(taskId);
    saveToDisk();
    emitChange('task_reopened', task);
    return structuredClone(task);
  }

  function updateTaskProcess(taskId, processInfo = {}) {
    if (!taskId || !processInfo || typeof processInfo !== 'object') return null;
    let task = tasksMap.get(taskId);
    if (!task) {
      loadFromDisk();
      task = tasksMap.get(taskId);
    }
    if (!task) return null;
    const normalizePid = (value) => {
      if (value === null || value === undefined || value === '') return null;
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    };
    for (const key of ['owner_pid', 'child_pid', 'child_pgid']) {
      if (Object.prototype.hasOwnProperty.call(processInfo, key) && processInfo[key] !== undefined) {
        task[key] = normalizePid(processInfo[key]);
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(processInfo, 'child_start_time') &&
      processInfo.child_start_time !== undefined
    ) {
      const raw = processInfo.child_start_time;
      task.child_start_time =
        (typeof raw === 'string' && raw.trim()) || (typeof raw === 'number' && Number.isFinite(raw))
          ? String(raw).trim()
          : null;
    }
    task.updated_at = new Date().toISOString();
    saveToDisk();
    emitChange('task_updated', task);
    return task;
  }

  function reloadFromDisk() {
    loadFromDisk();
  }

  function ensureFreshState() {
    loadFromDisk();
  }

  function updateTaskProgress(taskId, progressPatch = {}) {
    const task = tasksMap.get(taskId);
    if (!task) return null;
    const base = task.progress && typeof task.progress === 'object' ? task.progress : {};
    return updateTask(taskId, {
      progress: {
        ...base,
        ...(progressPatch && typeof progressPatch === 'object' ? progressPatch : {}),
        last_event_at:
          (progressPatch && progressPatch.last_event_at) || new Date().toISOString(),
      },
    });
  }

  function clearCompleted(opts = {}) {
    const includePaused = Boolean(opts?.includePaused);
    for (const [id, task] of tasksMap.entries()) {
      if (task.status === 'running') continue;
      if (task.status === 'paused_for_orchestrator' && !includePaused) continue;
      clearedTaskMarkers.set(id, String(task.updated_at || ''));
      tasksMap.delete(id);
    }
    saveToDisk();
    emitChange('cleared', null);
  }

  function getTasks(opts = {}) {
    if (!opts.skipDiskLoad) loadFromDisk();
    return [...tasksMap.values()].sort((a, b) => {
      if (a.status === 'running' && b.status !== 'running') return -1;
      if (b.status === 'running' && a.status !== 'running') return 1;
      return String(b.started_at || '').localeCompare(String(a.started_at || ''));
    });
  }

  function getTask(taskId, { reload = true } = {}) {
    if (reload || !tasksMap.has(taskId)) {
      loadFromDisk();
    }
    return tasksMap.get(taskId) || null;
  }

  function listRecentTasks({ limit = 10, status = null, tool = null, reload = true } = {}) {
    if (reload) loadFromDisk();
    const clamped = Math.min(100, Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 10));
    const list = [];
    for (const task of tasksMap.values()) {
      if (status && task.status !== status) continue;
      if (tool && task.tool !== tool) continue;
      list.push(task);
    }
    list.sort((a, b) => {
      const aTime = Date.parse(a.updated_at || a.started_at || '') || 0;
      const bTime = Date.parse(b.updated_at || b.started_at || '') || 0;
      if (bTime !== aTime) return bTime - aTime;
      return String(b.updated_at || b.started_at || '').localeCompare(String(a.updated_at || a.started_at || ''));
    });
    return list.slice(0, clamped);
  }

  function getSnapshot(config = {}, extra = {}) {
    const tasks = getTasks();
    return {
      updated_at: new Date().toISOString(),
      routing_policy: {
        mandatory_delegation: config?.routing_policy?.mandatory_delegation !== false,
        max_direct_read_lines: config?.routing_policy?.max_direct_read_lines ?? 120,
      },
      server_info: extra.server_info || null,
      topology: buildTopology(config, tasks),
      session_graph: buildSessionTopology(tasks),
      tasks,
      metrics: computeMetrics(tasks),
    };
  }

  if (logDir) loadFromDisk(logDir);

  return {
    on: (ev, fn) => emitter.on(ev, fn),
    off: (ev, fn) => emitter.off(ev, fn),
    setLogDir,
    startTask,
    markAttemptStart,
    markAttemptEnd,
    finishTask,
    reopenTask,
    updateTask,
    updateTaskProcess,
    updateTaskProgress,
    reloadFromDisk,
    ensureFreshState,
    clearCompleted,
    getTasks,
    getTask,
    listRecentTasks,
    getSnapshot,
  };
}

export default createStateStore;
