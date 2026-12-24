# GEMINI.md — 湘典 SiongDict 协作规范

本文件为常驻规则，补充仓库根目录 [AGENTS.md](./AGENTS.md) 中的开发与红线约定。

## OpenCode Go 子代理协作（`opencode-subagent`）

将耗 Token 的初稿实现、跨文件批量重构、单元测试编写与只读代码初审下放给 OpenCode Go 子代理时，**必须遵守 `opencode-subagent` 技能规范**：

1. **职责分工**
   - **主代理（Orchestrator）**：负责需求拆解、边界界定、指令下发、运行测试 / 静态检查 / 密钥自查、逐项复核 `git diff` 与最终提交。
   - **OpenCode Go 子代理**：负责初稿实现、批量重构、单测编写、只读代码初审；**禁止**直接执行 `git commit` / `git push` 或破坏性清理，**禁止**修改无关文件。
2. **调用方式（强制合规）**
   - 统一通过官方 `opencode run` CLI 调用；**严禁**自写 `curl` / Node / Python 脚本裸调 `/inference/go` API。
   - 默认模型集中配置在根目录 `opencode.json`（当前为 `opencode-go/deepseek-v4.1-flash`）；临时切换使用 `--model opencode-go/<model-id>`，不改动默认配置。
   - 常用模板：
     - 编码 / 重构 / 单测：`opencode run --auto --title "任务简述" "清晰的任务指令与验收边界（遵守 AGENTS.md）"`
     - 只读代码初审（不加 `--auto`）：`opencode run --title "代码初审" -f path/to/file "审查问题清单，不要修改文件。"`
     - 返工续接：`opencode run --continue "修正说明"` 或 `opencode run --session <id> "修正说明"`
3. **验证与红线**
   - 每次子代理执行后，主代理必须执行 `git status`、`git diff` 复核并运行对应测试（如 `./gradlew testDebugUnitTest`）与 `AGENTS.md` §1 的密钥/绝对路径自查。
   - 严禁在命令行、提示词、日志、文档或提交中打印、粘贴或硬编码 `OPENCODE_API_KEY`、签名凭证或建置机绝对路径。
   - 若遇到区域受限报错，提示用户在 OpenCode Console 的 `Settings > Privacy` 开启 `Global` 区域。

<!-- opencode-router:start -->
# Remote Agents Workspace Rules (opencode-router)

The 4-tier hierarchical router is enabled via the `opencode-router` CLI and the `/opencode-router` skill (explore -> coder -> fallback chain). L0 is the orchestrator and keeps its context focused on decisions, specs, and structured summaries.

## Rule 1: Explore before wide reading

When a task involves scanning more than 3 files, reading more than 300 lines, or analyzing verbose logs, call:

```bash
opencode-router explore --question "<question>" --workspace "$PWD"
```

Use the returned file paths, line ranges, and summary instead of reading whole files in L0.

## Rule 2: Delegate implementation

When a change is larger than 30 lines, spans multiple files, or requires a test-fix loop:

1. Author a precise Spec (goals, acceptance criteria, interfaces, edge cases).
2. Call with an explicit file allowlist and verification command:

```bash
opencode-router implement --spec "<spec>" --allowed-file <path> --verify "<command>" --workspace "$PWD"
```

3. If the 2-round circuit breaker trips (the same error fails 2 consecutive fix rounds), L2 stops. L0 must take over root-cause diagnosis, revise the Spec, and re-dispatch; never blindly retry.

## Rule 3: Keep judgment work in L0

Handle 1-2 line tweaks, architecture trade-offs, and security audits directly in L0. Do not route these tasks.

## Rule 4: Trust structured summaries, verify, and protect secrets

- Trust the router's structured summaries; read `log_path` on demand for full details.
- Always verify `git status`, `git diff`, and `verify_exit_code` yourself before accepting or delivering changes.
- NEVER let a subagent run `git commit` or `git push`.
- NEVER print or leak `OPENCODE_API_KEY` or any other secret in commands, logs, code, or replies.
<!-- opencode-router:end -->
