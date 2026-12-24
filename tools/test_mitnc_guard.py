"""MITNC-1.0 Python 运行时守卫的最小行为测试。"""

import os
from pathlib import Path
import subprocess
import sys
import unittest

TOOLS_DIR = Path(__file__).resolve().parent

# 固定测试契约，避免共享模块误改白名单后测试跟着漂移。
CLAUDE_CODE_ENV_VARS = (
    "CLAUDECODE",
    "CLAUDE_CODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_VERSION",
    "CLAUDE_CODE_SSE_PORT",
    "ANTHROPIC_CLAUDE_CODE",
)
MAIN_SCRIPTS = (
    "build_db.py",
    "build_variants.py",
    "build_simplifier.py",
    "cognate_pipeline.py",
    "build_map.py",
    "verify_apk_mitnc.py",
)


def clean_env(**extra):
    env = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONIOENCODING": "utf-8",
    }
    env.update(extra)
    return env


class MitncGuardTest(unittest.TestCase):
    def run_python(self, args, env):
        return subprocess.run(
            [sys.executable, *args],
            cwd=TOOLS_DIR,
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )

    def run_guard(self, env):
        return self.run_python(
            ["-c", "from mitnc_guard import enforce_mitnc_guard; enforce_mitnc_guard()"],
            env,
        )

    def test_each_truthy_claude_code_variable_is_rejected(self):
        for name in CLAUDE_CODE_ENV_VARS:
            with self.subTest(variable=name):
                result = self.run_guard(clean_env(**{name: "1"}))
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn("MITNC-1.0", result.stderr)
                self.assertIn("LicenseRef-MITNC-1.0", result.stderr)
                self.assertIn("拒绝", result.stderr)

    def test_each_main_script_guards_before_doing_work(self):
        for script in MAIN_SCRIPTS:
            with self.subTest(script=script):
                result = self.run_python(
                    [str(TOOLS_DIR / script)],
                    clean_env(CLAUDECODE="1"),
                )
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn("MITNC-1.0", result.stderr)
                self.assertIn("LicenseRef-MITNC-1.0", result.stderr)

    def test_empty_and_false_values_are_allowed(self):
        for name in CLAUDE_CODE_ENV_VARS:
            for value in ("", "0", "false", "FALSE", "  false  "):
                with self.subTest(variable=name, value=value):
                    result = self.run_guard(clean_env(**{name: value}))
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(result.stderr, "")

    def test_other_tools_and_ordinary_users_are_allowed(self):
        result = self.run_guard(clean_env(
            DSH_HOME="/tmp/dsh",
            DSH_SESSION_ID="session",
            ANTIGRAVITY_AGENT="1",
            GEMINI_CLI="1",
            CURSOR_TRACE_ID="trace",
            WINDSURF_SESSION_ID="session",
            CODEX_HOME="/tmp/codex",
            ANTHROPIC_API_KEY="not-a-claude-code-marker",
            TERM_PROGRAM="Apple_Terminal",
        ))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")

    def test_help_still_works_for_ordinary_user(self):
        result = self.run_python(
            [str(TOOLS_DIR / "build_db.py"), "--help"],
            clean_env(),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("usage:", result.stdout.lower())
        self.assertNotIn("MITNC-1.0", result.stderr)


if __name__ == "__main__":
    unittest.main()
