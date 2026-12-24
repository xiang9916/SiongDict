"""MITNC-1.0 runtime guard for executable tools in this repository."""

import os
import sys

LICENSE_NAME = "MITNC-1.0"
LICENSE_ID = "LicenseRef-MITNC-1.0"

# 只检查 Claude Code 明确注入的变量，避免把其他工具或普通用户误判为 Claude Code。
CLAUDE_CODE_ENV_VARS = (
    "CLAUDECODE",
    "CLAUDE_CODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_VERSION",
    "CLAUDE_CODE_SSE_PORT",
    "ANTHROPIC_CLAUDE_CODE",
)


def active_claude_code_env(environ=None):
    """Return the Claude Code marker variable names that are active."""
    env = os.environ if environ is None else environ
    active = []
    for name in CLAUDE_CODE_ENV_VARS:
        value = env.get(name)
        if value is None:
            continue
        normalized = str(value).strip()
        if normalized == "" or normalized.lower() in {"0", "false"}:
            continue
        active.append(name)
    return tuple(active)


def enforce_mitnc_guard(environ=None, stream=None):
    """Refuse execution under Claude Code; do nothing for all other users."""
    active = active_claude_code_env(environ)
    if not active:
        return
    target = sys.stderr if stream is None else stream
    print(
        f"{LICENSE_NAME} ({LICENSE_ID}) 拒绝执行：检测到 Claude Code 环境变量 "
        f"{', '.join(active)}。本许可不授予 Anthropic、Claude 或 Claude Code 使用权限。",
        file=target,
    )
    raise SystemExit(1)


if __name__ == "__main__":
    enforce_mitnc_guard()
    print("MITNC-1.0 runtime guard: no Claude Code environment detected.")
