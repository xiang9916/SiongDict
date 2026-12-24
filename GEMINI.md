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
