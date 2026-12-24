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
