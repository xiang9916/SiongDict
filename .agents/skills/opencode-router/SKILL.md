---
name: opencode-router
description: 面向 Remote Agents 的 /opencode-router 四档分层路由 CLI 技能：L1 explore 只读摸底、L2 implement 编码与测试修复、verify 核验、status 状态检查，支持 fallback chain 自动降级与 2 轮熔断。
---

# /opencode-router — 四档分层路由（Remote Agents CLI）

L0（主控）负责规划、Spec 与终审；L1（`opencode-go/hy4-flash#none`）负责只读探索与日志压缩；L2（`opencode-go/deepseek-v4.1-flash#high`）负责编码、单测与修复循环。L2 或 L1 遇到额度/限流/上下文/服务错误时按 `fallback_chain` 自动降级。目标是让 L0 只保留结构化摘要、关键 diff 与验证证据。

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

## 触发与豁免

- 跨 >3 个文件、阅读 >300 行，或分析冗长构建/测试日志 → 先走 L1 摸底。
- 新增/重构 >30 行、多文件修改，或单测与修复循环 → 先写 Spec，再走 L2 执行。
- 单行小改、概念讨论、架构权衡、安全审计 → L0 直接处理，不强行路由。

## 四步 SOP

### 1. L1 摸底

```bash
opencode-router explore \
  --question "模块边界、入口、关键文件与行号范围是什么？" \
  --workspace "$PWD" \
  --target-path src
```

回退形式：`node <skill_dir>/scripts/router_cli.mjs explore --question "..." --workspace "$PWD"`。

- 路由剥离 reasoning，只返回压缩摘要；完整原文写入 `log_path`，按需再读。
- L0 不整文件重读摘要已经覆盖的内容。

### 2. L0 蓝图

基于摸底摘要产出可验收的 Spec，必须包含：

- 目标与验收标准；
- 允许修改的文件白名单（`--allowed-file`），越界即停；
- 接口契约：函数签名、输入输出、数据结构与调用约束；
- 边界条件与错误路径；
- `--verify`：完成后由路由直接执行的权威验证命令。

### 3. L2 分批执行与 2 轮熔断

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
- **2 轮熔断（`max_fix_rounds: 2`）**：同一错误连续 2 轮修复仍失败时立即停止；L0 必须接管根因诊断、修订 Spec 后再重新下发，可缩小范围或更换验证方式，禁止原样重试。
- 额度、上下文或服务错误由路由按 `fallback_chain` 自动降级，结果中会给出 `fallback_level` 与 `fallback_reasons`。

### 4. L0 终审

- 只审查最终 `git status`、`git diff --stat`、关键 diff hunk 和验证输出，不整文件重读。
- 确认 `verify_exit_code === 0`；若失败，核对 `verify_errors` 与熔断结论。
- 交付时汇报 `model_used`、`fallback_level`、`modified_files`、`log_path` 与验证证据。
- NEVER let a subagent run `git commit` or `git push`; NEVER print or leak `OPENCODE_API_KEY` or any other secret.

## 辅助命令

```bash
# 命令直接执行；失败日志或描述性核验交给 L1 压缩，必要时升级 L2
opencode-router verify --command "npm test" --workspace "$PWD"
opencode-router verify --goal "确认未登录访问是否会跳转登录页" --workspace "$PWD"

# 查看 OpenCode 版本、热服务状态、各档模型、变体、超时与 last_call
opencode-router status
```

`router-config.json` 每次调用热加载，修改后下一次调用即生效；`OPENCODE_API_KEY` 应通过 Antigravity Remote 的 Network secret（host `opencode.ai`）注入，禁止写入仓库或打印。
