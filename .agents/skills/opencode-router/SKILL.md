---
name: opencode-router
description: 面向 Remote Agents 的 /opencode-router 强制四档分层路由 CLI 技能：所有探索必须走 L1 explore、所有代码修改必须走 L2 implement、所有验证走 verify，配合 .agents/hooks.json 强制拦截直改与大文件直读，支持 fallback chain 自动降级与 2 轮熔断。
---

# /opencode-router — 强制四档分层路由（Remote Agents CLI）

L0（主控）负责规划、精确 Spec 与终审；路由按**全局活跃并发数**动态选择免费优先或直走付费：L1 单并发优先 `opencode/hy4-flash-free#medium`（多并发 ≥ 2 直走 `opencode-go/hy4-flash#medium`）；L2 单并发优先 `opencode/deepseek-v4.1-flash-free#high`（多并发 ≥ 2 直走 `opencode-go/deepseek-v4.1-flash#high`）；L4 取证单并发优先 `opencode/muse-ember-1.1-free`（多并发 ≥ 2 直走 `opencode-go/muse-ember-1.1`）；Swarm 统一默认走付费 `opencode-go/deepseek-v4.1-flash#high`。目标是让 L0 只保留结构化摘要、关键 diff 与验证证据。

## 调用方式与依赖准备

优先直接调用 `opencode-router`；若当前环境没有该命令，回退到脚本：

```bash
opencode-router status --workspace "$PWD"
# 或
node <skill_dir>/scripts/router_cli.mjs status --workspace "$PWD"
```

若 `opencode` 尚未安装或环境未初始化，先引导执行：

```bash
bash <skill_dir>/scripts/setup-opencode.sh
```

该脚本会幂等安装 OpenCode CLI、写全局 `~/.config/opencode/opencode.json`（不含密钥），并安装 `~/.opencode/bin/opencode-router` shim。

## 强制委派策略（Hook 级硬约束 + 适度放宽）

Remote 一键安装已将 `opencode-router-mandatory-delegation` 写入 `.agents/hooks.json`（支持 `{ hookEventName, toolCall }` 与 `{ hook_event_name, tool_name, tool_input }` 两种负载格式）：

- **强制 L1 探索**：所有扫仓、全局搜索和大文件阅读（> 120 行）必须调用 `opencode-router explore`（默认 `#medium` reasoning），L0 直接宽泛读/搜会被 Hook 拦截。
- **强制 L2 实现 + 适度放宽**：所有超出放宽范围的代码改动必须先写 Spec，再调用 `opencode-router implement`。Hook 仅允许：`*.md`、Artifact/日志/临时 Spec、轻量级配置文件（`*.json` / `*.yaml` / `*.yml` / `*.toml` / `*.ini` / `*.env.example`，且现有文件与写入内容均 <= `max_direct_config_bytes: 51200` 与 `max_direct_config_lines: 500` 行），以及对**已存在**常规文件的 **<= 20 行**（`max_direct_edit_lines`）原地编辑（仅 `replace_file_content` / `multi_replace_file_content` / `edit_file` / `apply_patch`）。
- **明确阻断**：锁文件（`package-lock.json`、`pnpm-lock.yaml`、`yarn.lock`、`Cargo.lock`、`composer.lock`、`poetry.lock`、`bun.lock`、`bun.lockb`、`npm-shrinkwrap.json`、`shrinkwrap.json`、`flake.lock`、`uv.lock`，大小写不敏感）、超大配置、新建/覆盖/删除代码文件（`write_to_file` / `create_file` / `delete_file`）一律必须委派 L2。
- **强制验证**：测试/构建核验走 `opencode-router verify` 或 `implement --verify`。
- **派发前极简汇报（每次必报，长对话亦不可省略）**：每次派出子代理（`explore` / `implement` / `swarm` / `review` / 委派型 `verify`）前，先用一句话向用户极简汇报派出的子代理数量与使用模型（例：`派出 1 个 L1 探索子代理（单并发优先 opencode/hy4-flash-free#medium，多并发直走 opencode-go/hy4-flash#medium）` 或 `并行派出 2 个 L2 实现子代理（多并发直走 opencode-go/deepseek-v4.1-flash#high）`）。
- 仅纯概念问答、架构权衡与 Artifact 编写留在 L0 直接处理；绝不整文件重读已覆盖摘要的内容。

## 异步任务句柄与历史任务恢复（防 3 分钟 MCP 超时）

- 长任务（多文件实现、Swarm、大范围探索/评审）传 `--async`，立即返回 `status: "running"` 与 `task_id`，避免 MCP 客户端约 3 分钟超时断开。
- `opencode-router wait --task-id <id> [--wait-sec 30]` 等待完成或返回进度（默认 30s、上限 120s，等待超时不会取消任务）；`opencode-router cancel --task-id <id>` 取消并回收服务端 MCP 中止信号与子进程组。
- 断连或跨进程恢复：`opencode-router task --task-id <id>` 查询状态/摘要/`session_id`/`log_path`/进度/修改文件；`opencode-router recent-tasks [--limit 10] [--status ...] [--tool ...]` 列出最近任务，从持久化状态恢复结果。

## L0 均衡路由策略（免费优先 + 会话级付费切换 + 变体缓存）

- 常规探索先走免费层；遇到免费额度限制（含 `FreeLimitGoActiveError`）会记录全局冷却（Go active 扩展冷却 2h），冷却期内自动跳过免费层。
- **会话级免费→付费切换（conversation-scoped）**：同一会话在免费层额度耗尽/失败并切换到付费后，按 `conversation_paid_ttl_sec`（默认 `86400`s）缓存付费偏好，TTL 内后续调用直接优先付费，避免反复探测已耗尽免费模型。
- L0 对**复杂、多文件或延迟敏感**任务动态传 `--prefer-paid`（`prefer_paid: true`），跳过免费层直走付费高可靠链路。
- 小型单文件编辑 / 轻量补丁在 `implement` 使用 `--profile coder_fast`（`profile: "coder_fast"`）降低延迟；复杂改动使用 `coder`。
- **Variant unavailable 缓存**：遇到 `Variant unavailable` 先去掉 `#variant` 同模型重试一次，并按 `variant_unavailable_ttl_sec`（默认 `1800`s）缓存该变体不可用状态，避免短时间重复失败尝试。

## 可靠性与进度默认值

- **同步预算与自动后台化**：同步调用默认 150s deadline（`--deadline-sec` / `sync_deadline_sec`），`auto_background_on_sync_deadline: true` 时在触及同步 deadline 前自动转为后台任务句柄（`status: "running"` + `task_id`），超时返回可恢复结果。
- **空闲挂起超时**：60s 无输出空闲超时（`--idle-timeout-sec` / `idle_timeout_sec`），避免子进程静默挂起。
- **写锁排队快速失败**：写锁等待默认 15s（`--queue-timeout-sec` / `write_queue_timeout_sec`），超时直接返回 `status: "busy"` 与 `busy_holders`。
- **0-token 实时进度**：L2 超时进度默认从 NDJSON 事件流提取（`progress_check_mode: "ndjson"`），不额外消耗模型 token。
- **常驻热服务**：自动复用/启动持久化 warm `opencode serve`（默认 `http://127.0.0.1:4099`），降低冷启动延迟。
- **探索模型与大文件规则**：L1 explore 使用 `#medium` reasoning；>100KB 的大文件（日志、JSONL、JSON dump、DB、minified bundle）禁止分段顺序读取，必须用只读脚本/命令（`rg`、`head/tail`、`jq`、`python3 -c`、`node -e` 等）定向提取。

## 四步 SOP

### 1. L1 摸底（强制）

```bash
opencode-router explore \
  --question "模块边界、入口、关键文件与行号范围是什么？" \
  --workspace "$PWD" \
  --target-path src
```

回退形式：`node <skill_dir>/scripts/router_cli.mjs explore --question "..." --workspace "$PWD"`。

- 路由剥离 reasoning，只返回压缩摘要；完整原文写入 `log_path`，按需再读。
- L0 不整文件重读摘要已经覆盖的内容，仅按需定向查看 <= 120 行的行号范围或 `log_path`。

### 2. L0 蓝图

基于摸底摘要产出可验收的 Spec，必须包含：

- 目标与验收标准；
- 允许修改的文件白名单（`--allowed-file`），越界即停；
- 接口契约：函数签名、输入输出、数据结构与调用约束；
- 边界条件与错误路径；
- `--verify`：完成后由路由直接执行的权威验证命令。

### 3. L2 分批执行与 2 轮熔断（强制）

独立子任务拆成多次 `implement` 调用，每次只下发一个 Spec、文件白名单和验证命令：

```bash
opencode-router implement \
  --spec-file .spec.md \
  --allowed-file src/example.mjs \
  --verify "node --test tests/example.test.mjs" \
  --workspace "$PWD"
```

回退形式：`node <skill_dir>/scripts/router_cli.mjs implement --spec "..." --allowed-file src/example.mjs --verify "..." --workspace "$PWD"`。

- 回收 `modified_files`、`git_diff_stat`、`verify_exit_code`、`verify_errors`、`summary`、`fallback_level`、`fallback_reasons` 与 `log_path`。
- 同步调用 150s deadline 且 `auto_background_on_sync_deadline: true` 时会自动转为后台任务句柄（`task_id`）；长任务也可主动传 `--async`，随后用 `wait` / `cancel` / `task` / `recent-tasks` 跨进程等待、取消或恢复。
- **2 轮熔断（`max_fix_rounds: 2`）**：同一错误连续 2 轮修复仍失败时立即停止；L0 必须接管根因诊断、修订 Spec 后再重新下发，可缩小范围或更换验证方式，禁止原样重试。
- 额度、上下文或服务错误由路由按 `fallback_chain` 自动降级，结果中会给出 `fallback_level` 与 `fallback_reasons`。

### 4. L0 终审

- 只审查最终 `git status`、`git diff --stat`、关键 diff hunk 和验证输出，不整文件重读。
- 确认 `verify_exit_code === 0`；若失败，核对 `verify_errors` 与熔断结论。
- NEVER let a subagent run `git commit` or `git push`; NEVER print or leak `OPENCODE_API_KEY` or any other secret.

## 辅助与进阶命令（v1.5 动态工作流 / 作用域黑板 / 异步句柄 / 均衡路由）

```bash
# 多阶段动态工作流（自动挂载隔离黑板；中间过程内部过滤流转；支持并行分支、when 条件与受控返工）
opencode-router workflow --plan-file .workflow-plan.json --prefer-paid --workspace "$PWD"

# 工作流遇致命阻塞暂停后，主控写入权威裁决并原位续跑
opencode-router workflow \
  --resume \
  --workflow-id <workflow_id> \
  --decisions '[{"type":"contract","title":"L0 裁决","content":"统一采用方案 A 接口契约"}]' \
  --workspace "$PWD"

# 查看或写入任务级作用域黑板（仅信息互通，严禁调度；任务结束自动只读归档）
opencode-router blackboard --list
opencode-router blackboard --scope-id <scope_id> --type blocker
opencode-router blackboard --scope-id <scope_id> --write --type contract --title "API 契约" --content "..."

# 并行分片 Swarm（默认付费档位 coder: opencode-go/deepseek-v4.1-flash#high，自动启用本批次隔离黑板）
opencode-router swarm \
  --mode readonly \
  --shared-sop "按统一清单审计每个模块的边界条件与错误处理" \
  --tasks '[{"id":"s1","target":"src/a.mjs"},{"id":"s2","target":"src/b.mjs"}]' \
  --workspace "$PWD"

# 写模式开启 worktree 隔离（Swarm 部分失败保留：无冲突成功分片自动合并并清理，冲突/失败分片 patch 保留在 log_dir 交由 L0 处理）
opencode-router swarm \
  --mode write \
  --isolate-worktree \
  --sop-file .swarm-sop.md \
  --tasks-file .swarm-tasks.json \
  --workspace "$PWD"

# L3 Critic 轻量级默认评审（严格只读，默认 glm-5.3#max，多模态/回退 kimi-k3.1-pro#high；推荐触发 + 软拦截）
opencode-router review --mode spec_review --content-file .spec.md --workspace "$PWD"
opencode-router review --mode diff_review --content "审查本次重构 Diff" --workspace "$PWD"

# 实现验证通过后自动触发 L3 diff_review
opencode-router implement --spec-file .spec.md --allowed-file src/a.mjs --verify "npm test" --review-after-verify --workspace "$PWD"

# 命令直接执行；失败日志或描述性核验交给 L1 压缩，必要时升级 L2
opencode-router verify --command "npm test" --workspace "$PWD"
opencode-router verify --goal "确认未登录访问是否会跳转登录页" --workspace "$PWD"

# 异步执行长任务并稍后等待/取消（防 3 分钟 MCP 超时）
opencode-router implement --spec-file .spec.md --allowed-file src/a.mjs --verify "npm test" --async --workspace "$PWD"
opencode-router wait --task-id <task_id> --wait-sec 60
opencode-router cancel --task-id <task_id>

# 断连后找回任务结果
opencode-router task --task-id <task_id>
opencode-router recent-tasks --limit 10 --status done

# L0 均衡路由：延迟敏感动态跳免费层；小型单文件编辑用 coder_fast 低延迟
opencode-router explore --question "..." --prefer-paid --workspace "$PWD"
opencode-router implement --spec-file .spec.md --allowed-file src/a.mjs --profile coder_fast --verify "npm test" --workspace "$PWD"

# 查看 OpenCode 版本、热服务状态、并发上限、工作流/黑板护栏、L3 Critic、Swarm 档位、强制路由策略与 last_call
opencode-router status
```

`router-config.json` 每次调用热加载，修改后下一次调用即生效；`OPENCODE_API_KEY` 应通过 Antigravity Remote 的 Network secret（host `opencode.ai`）注入，禁止写入仓库或打印。

