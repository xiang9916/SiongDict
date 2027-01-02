# Remote Agents Workspace Rules (opencode-router — MANDATORY DELEGATION)

The 4-tier hierarchical router is **MANDATORY** in this workspace via the `opencode-router` CLI, the `/opencode-router` skill, and `.agents/hooks.json` (`PreToolUse` enforcement). L0 is strictly the orchestrator (planning, Specs, diff review, final delivery). Local and Remote share the same 7 business rules; only the tool invocation syntax differs.

## Rule 1: Mandatory L1 Exploration (`opencode-router explore`)

- **ALL** codebase exploration, file searching, broad source reading (> 120 lines), and build/test log analysis MUST call:

```bash
opencode-router explore --question "<question>" --workspace "$PWD"
```

- Direct workspace searches (`grep_search`, `find_by_name`) and broad/full-file reads in L0 are **blocked by `.agents/hooks.json`**. Use the returned file paths, line ranges, and summary instead; only inspect targeted line ranges (<= 120 lines) or `log_path` when needed.
- `explore` uses `#medium` reasoning. For large files (>100KB logs, JSONL, JSON dumps, DBs, minified bundles), never read sequentially in chunks; use read-only shell/script extraction (`rg`, `head/tail`, `wc`, `jq`, `python3 -c`, `node -e`, etc.).

## Rule 2: Mandatory L2 Implementation (`opencode-router implement`)

- **ALL** workspace file modifications beyond the moderate Hook relaxation MUST be delegated. Direct edits are blocked by `.agents/hooks.json` except explicitly allowed cases:
  - **Moderate Hook relaxation**: direct edits are allowed only for Antigravity artifacts/logs/spec temp files, `*.md`, lightweight config files (`*.json`, `*.yaml`, `*.yml`, `*.toml`, `*.ini`, `*.env.example`), and small in-place edits (`<= max_direct_edit_lines`, default **20** lines) to **existing** regular workspace files via in-place tools only (`replace_file_content`, `multi_replace_file_content`, `edit_file`, `apply_patch`).
  - **Lockfiles are NEVER directly editable**: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, `composer.lock`, `poetry.lock`, `bun.lock`, `bun.lockb`, `npm-shrinkwrap.json`, `shrinkwrap.json`, `flake.lock`, `uv.lock` (case-insensitive).
  - **Oversized configs are NEVER directly editable**: existing file > `max_direct_config_bytes` (**51200** / 50KB) or > `max_direct_config_lines` (**500** lines), or incoming content for `write_to_file`/`create_file` exceeding those limits, MUST delegate to L2.
  - **New/overwritten/deleted code files MUST delegate to L2**: `write_to_file`, `create_file`, and `delete_file` on code files (creating brand-new code files, overwriting, or deleting files) are always blocked in L0 even when small.
- Workflow:
  1. Author a precise Spec (goals, acceptance criteria, interfaces, edge cases).
  2. Delegate with an explicit file allowlist and verification command:

```bash
opencode-router implement --spec "<spec>" --allowed-file <path> --verify "<command>" --workspace "$PWD"
```

  3. If the 2-round circuit breaker trips (the same error fails 2 consecutive fix rounds), L2 stops. L0 must take over root-cause diagnosis, revise the Spec, and re-dispatch; never blindly retry.
  4. If L2 hits its timeout (default 10min), the router automatically asks L2 for a 2min read-only progress report and returns `status: "timed_out"`, `session_id`, `progress_check`, and `modified_files`. L0 evaluates whether to resume via `opencode-router implement --session-id <id> --timeout-sec <sec>` or stop/take over.
  5. **Balanced routing (L0 policy)**: routine exploration tries the free tier first (free-limit errors set a global cooldown; `FreeLimitGoActiveError` extends it to 2h). **Conversation-scoped free→paid switching** is cached per conversation via `conversation_paid_ttl_sec` (default **86400**s): once a conversation switches to paid after free-tier exhaustion/failure, subsequent calls in that conversation prefer paid until the TTL expires instead of repeatedly probing exhausted free models. L0 dynamically passes `--prefer-paid` (`prefer_paid: true`) for complex, multi-file, or latency-sensitive tasks. Small single-file edits / light patches use `--profile coder_fast` (`profile: "coder_fast"`) for lower latency; complex changes use `coder`. **Variant-unavailable caching**: when a model reports `Variant unavailable`, the router retries once without `#variant` and caches variant-unavailable for `variant_unavailable_ttl_sec` (default **1800**s) to avoid repeated failed attempts.

## Rule 3: Parallel Sharded Swarm (`opencode-router swarm`)

- When a locked SOP applies to multiple independent files or modules, run parallel sharded execution via:

```bash
opencode-router swarm --mode readonly --shared-sop "<sop>" --tasks-file .swarm-tasks.json --profile coder --workspace "$PWD"
```

- Default Swarm profile is paid `coder` (`opencode-go/deepseek-v4.1-flash#high`); `explore` override is also available.
- For `--mode write`: declare non-empty, pairwise-disjoint `allowed_files` per task, or pass `--isolate-worktree`.
- **Swarm partial-failure preservation**: conflict-free succeeded shards are auto-merged back to the workspace and cleaned up, while conflicted or failed shard patches are preserved in `log_dir` for L0 resolution; partial successes are never discarded.

## Rule 4: Heterogeneous L3 Critic Review (`opencode-router review`)

- **Lightweight L3 Critic review default** (recommended trigger + soft-block): before finalizing complex Specs (`--mode spec_review`), after multi-file/high-risk changes (`--mode diff_review`, or `implement --review-after-verify`), or before delivering key docs (`--mode doc_review`), L0 SHOULD invoke a single lightweight read-only L3 review by default:

```bash
opencode-router review --mode diff_review --content "<goal>" --workspace "$PWD"
```

- For large diffs / multi-file reviews, `review` automatically runs heterogeneous **L4 Review Scout** (single concurrency: `opencode/muse-ember-1.1-free` → `opencode-go/muse-ember-1.1`; multi concurrency ≥ 2: directly `opencode-go/muse-ember-1.1`, 3min read-only) first to extract an independent evidence pack for L3 (gracefully falling back to L3 reading files directly if L4 times out/fails).
- Default L3 is lightweight text-only `opencode-go/glm-5.3#max` (600s, 200K); auto-routes major frontend changes / standalone visual/design reviews to `opencode-go/kimi-k3.1-pro#high` (600s, 262K), PDF/auxiliary screenshots via L4 description for `glm-5.3#max`, Kimi failure to L4 + `glm-5.3#max` (or text-only with unreviewed note if L4 also fails); supports `--multimodal` / `--no-multimodal` / `--attachment`.
- When `verdict === "BLOCK"`, prioritize fixing `blocking_issues` or explicitly explain the override rationale to the user; L0 retains final decision authority.

## Rule 5: Mandatory Verification (`opencode-router verify`)

- Run test/build checks or descriptive verification goals through `opencode-router verify --command "<cmd>" --workspace "$PWD"` (or `--verify` inside `implement`). Passing shell commands finish in the direct shell fast path with 0 model tokens; failures compress via L1 and escalate to L2 if needed.

## Rule 6: L0 Boundaries, Pre-Dispatch Brief, Verification, and Secret Safety

- Keep only pure conceptual Q&A, architecture trade-offs, Spec authoring, and final review in L0; never re-read full files already covered by structured summaries.
- **Pre-dispatch brief (mandatory — EVERY dispatch, even in long conversations)**: Before dispatching any subagent (`opencode-router explore` / `implement` / `swarm` / `review` / delegated `verify`), briefly tell the user in one line how many subagents are being dispatched and which model(s) they use (e.g., `派出 1 个 L1 探索子代理（单并发优先 opencode/hy4-flash-free#medium，多并发直走 opencode-go/hy4-flash#medium）`, `并行派出 4 个 Swarm 分片子代理（coder: opencode-go/deepseek-v4.1-flash#high）`, or `派出 1 个 L3 Critic 对抗评审子代理（opencode-go/glm-5.3#max；多模态 opencode-go/kimi-k3.1-pro#high）`).
- Always verify `git status`, `git diff`, and `verify_exit_code` yourself before accepting or delivering changes.
- NEVER let a subagent run `git commit` or `git push`.
- NEVER print or leak `OPENCODE_API_KEY` or any other secret in commands, logs, code, or replies.
- Use `opencode-router status` to view the Local Plugin Dashboard URL (`http://127.0.0.1:4098` by default), which provides a read-only live view of session relationship topology, workflow stage progression, and scoped blackboard streams.

## Rule 7: Async Task Handles, Recovery, and Reliability Defaults

- Long tasks (multi-file `opencode-router implement`, `swarm`, `workflow`, broad exploration/review) should pass `--async` (`async: true`) to return `status: "running"` + `task_id` immediately and avoid ~3-minute MCP client timeouts.
- **Auto-background on sync deadline**: synchronous calls use a 150s sync deadline (`sync_deadline_sec`, `auto_background_on_sync_deadline: true`) and automatically convert to a background task handle before hitting the client timeout.
- Poll/wait with `opencode-router wait --task-id <id> --wait-sec <sec>` (default 30s, max 120s; timeout does not cancel the task) and cancel with `opencode-router cancel --task-id <id>` (reclaims the MCP abort signal and child process group).
- **Cross-process wait/cancel/task recovery**: after disconnects or across processes, recover results with `opencode-router task --task-id <id>` or `opencode-router recent-tasks --limit <n> [--status <s>] [--tool <t>]`.
- Reliability defaults: 60s idle hang timeout, 15s write-lock queue fast-fail (`status: "busy"` with `busy_holders`), 0-token NDJSON real-time progress, and a persistent warm `opencode serve` server.

## Rule 8: Orchestrator-Led Dynamic Workflow & Scoped Blackboard (`opencode-router workflow` / `blackboard`)

- **Natural scheduling upgrade**: single-step tasks continue using `opencode-router explore` / `implement` / `verify` / `review` / `swarm` directly; multi-stage orchestrated tasks (parallel explore, conditional `when` branches, batched implement, verify + review chains, bounded rework) upgrade to `opencode-router workflow` so intermediate verbose outputs stay filtered inside the workflow and only concise results, circuit-breaker trips, or decision pauses (`paused_for_orchestrator`) return to L0.
- **Bounded rework & parallel blocker semantics**: verify fixes cap at 2 rounds, review `BLOCK` auto-reworks default to 1 round, and workflow total reworks cap at `max_total_reworks` (default 3). On a fatal blocker, contract conflict, or rework limit in a parallel branch, independent in-flight sibling branches finish and preserve outputs while dependent downstream stages pause; L0 writes authoritative decisions to the blackboard and resumes in-place via `opencode-router workflow --resume --workflow-id <id> --decisions-file .decisions.json`.
- **Scoped Blackboard & control-plane boundary**: `workflow` and standalone `swarm` each auto-create an isolated task-scoped blackboard (`finding`, `contract`, `review`, `blocker`), readable/writable by L0 via `opencode-router blackboard --scope-id <id> [--read | --write | --resolve <entry_id> | --list]`. L0 entries hold highest authority (`orchestrator`); workers strictly exchange concise facts and **MUST NEVER** dispatch tasks, spawn subagents, or loop peer conversations via the blackboard. Completed/terminal scopes archive automatically to strictly read-only for historical inspection.

