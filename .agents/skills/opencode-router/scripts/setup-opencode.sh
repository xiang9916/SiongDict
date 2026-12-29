#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"

export PATH="$HOME/.opencode/bin:$PATH"

# Ensure non-interactive shells source exports in ~/.bashrc
if [ -f "$HOME/.bashrc" ]; then
  sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null || true
else
  touch "$HOME/.bashrc"
fi

# Idempotently install OpenCode CLI v2
if ! command -v opencode >/dev/null 2>&1; then
  curl -fsSL https://opencode.ai/v2/install | bash
fi

# Idempotently persist PATH in ~/.bashrc
PATH_LINE='export PATH="$HOME/.opencode/bin:$PATH"'
if ! grep -qxF "$PATH_LINE" "$HOME/.bashrc" && ! grep -qF '/.opencode/bin' "$HOME/.bashrc"; then
  printf '\n# opencode\n%s\n' "$PATH_LINE" >> "$HOME/.bashrc"
fi

# Idempotently install the opencode-router executable shim
mkdir -p "$HOME/.opencode/bin"
cat > "$HOME/.opencode/bin/opencode-router" <<EOF
#!/usr/bin/env bash
set -euo pipefail

if [ -f "\$PWD/.agents/skills/opencode-router/scripts/router_cli.mjs" ]; then
  CLI_PATH="\$PWD/.agents/skills/opencode-router/scripts/router_cli.mjs"
elif [ -f "$SCRIPT_DIR/router_cli.mjs" ]; then
  CLI_PATH="$SCRIPT_DIR/router_cli.mjs"
elif [ -f "$SCRIPT_DIR/../scripts/router_cli.mjs" ]; then
  CLI_PATH="$SCRIPT_DIR/../scripts/router_cli.mjs"
elif [ -f "\$PWD/scripts/router_cli.mjs" ]; then
  CLI_PATH="\$PWD/scripts/router_cli.mjs"
elif [ -f "\$HOME/.opencode-router/scripts/router_cli.mjs" ]; then
  CLI_PATH="\$HOME/.opencode-router/scripts/router_cli.mjs"
else
  echo "opencode-router: router_cli.mjs not found" >&2
  exit 1
fi

exec node "\$CLI_PATH" "\$@"
EOF
chmod +x "$HOME/.opencode/bin/opencode-router"

# Idempotently write global OpenCode configuration (no secrets)
mkdir -p "$HOME/.config/opencode"
cat > "$HOME/.config/opencode/opencode.json" <<'EOF'
{
  "$schema": "https://opencode.ai/config.json",
  "model": "opencode-go/deepseek-v4.1-flash",
  "permissions": [
    { "action": "read", "resource": "*", "effect": "allow" },
    { "action": "edit", "resource": "*", "effect": "allow" },
    { "action": "glob", "resource": "*", "effect": "allow" },
    { "action": "grep", "resource": "*", "effect": "allow" },
    { "action": "shell", "resource": "*", "effect": "allow" },
    { "action": "read", "resource": "*.env", "effect": "ask" },
    { "action": "read", "resource": "*.env.*", "effect": "ask" },
    { "action": "read", "resource": "*.env.example", "effect": "allow" }
  ]
}
EOF

echo "OpenCode environment ready: $(opencode --version)"
