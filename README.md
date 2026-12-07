# Agent Pool

A VS Code extension for running coding-agent CLIs side by side. You pick an **orchestrator**
agent; it hands tasks to **worker** agents, picking a model for each, and you watch every one of
them in a live terminal or on a map of who started whom.

## Supported agents

| Agent | CLI | Orchestrator | Worker (one-shot) |
|---|---|---|---|
| Claude Code | `claude` | interactive, bootstrap via `--append-system-prompt` | `claude -p` |
| OpenCode | `opencode` | interactive | `opencode run` |
| Antigravity | `agy` | interactive | `agy -p` |
| Cline | `cline` | `cline --tui` | `cline --plan --auto-approve true` (read-only) |
| Muse Code | `muse` | interactive | `muse exec` |

Agents that aren't on your `PATH` are shown as not installed and can't be picked.

## Providers (Settings → Providers)

Agent Pool **never stores provider credentials**: each CLI keeps its own sign-in, and Agent Pool
only reads the display fields (account, plan, models). For each CLI the card shows:

- **Account**: who is signed in, the plan, and whether it is **Free** or **Paid**.
- **Sign in**: runs the CLI's own login inside the card (link, device code, or a field to paste
  the browser's code back), after [T3 Code](https://github.com/pingdotgg/t3code) (MIT).
- **Health**: re-checked every 10 minutes (Settings → General); **Check now** sends the CLI one
  tiny real request. Models that hit a quota, rate limit or outage rest until a re-test passes.
- **Quota**: the CLI's own limits (Antigravity).
- **Usage · 30 days**: calls and tokens per model from the CLI's own records, with cost where the
  CLI records one (OpenCode at list price, Cline as charged). Claude Code and Muse show tokens
  only (plan or account, no per-token charge); Antigravity keeps no per-model log.
- **Models**: the CLI's models, free ones marked; OpenCode's carry context size and capabilities.

## Delegation: the `pool` command

Inside a session the orchestrator gets a `pool` command:

```bash
pool models                      # the live pool: 3 models per worker, cheapest first
pool models opencode free        # search one worker's full list
pool spawn opencode:opencode/hy4-flash-free "task"   # run a worker on a model
pool spawn claude "task"         # or on the CLI's default model
pool skill                       # the dispatch guide, for CLIs without the installed skill
```

The **pool-dispatch skill** (`skills/pool-dispatch/SKILL.md`) tells the orchestrator how to pick:
smallest model that fits, free before paid, never a resting model. Agent Pool installs it once
into each CLI's own skills folder (`~/.claude/skills`, `~/.gemini/config/skills`,
`~/.agents/skills`) and keeps those copies up to date; a same-named skill it didn't write is left
alone. Session instructions only point to it, so it isn't pasted into every session.

## Using it

1. Open a folder, run **Agent Pool: New Chat** from the Command Palette.
2. Pick an orchestrator and the workers it may start, then type a task.
3. Sessions are saved per folder. The **⋯** menu on a session renames, archives or deletes it;
   archived sessions can be restored from **Settings → Archived**.
4. **Settings** (bottom-left) has General (defaults, health checks, confirmations), Providers and
   Archived.

## Development

```bash
npm install
npm run compile   # clean build: host, webview typecheck, webview bundle
npm test          # clean build, then node:test unit tests
```

Press **F5** in VS Code to launch an Extension Development Host.

```
src/
  extension.ts        panel, message routing, wiring
  protocol.ts         every host <-> webview message type, and the one validator for webview input
  agents.ts           agent CLI definitions (launch and one-shot arguments)
  settings.ts         typed, validated settings
  providers/
    service.ts        provider state: probes, sign-in flows, health schedule, cooldowns
    probes.ts         reads each CLI's account, plan, models and quota
    live-checks.ts    the tiny real request each health check sends
    usage.ts          tokens and cost per model from each CLI's records
    login-scan.ts     finds the link, device code and paste prompt in login output
    cli.ts            runs short CLI commands safely (no shell, time and output limits)
  pool/
    server.ts         the `pool` command and its socket
    roster.ts         picks and orders the model pool; spots limits in worker output
    skill.ts          installs the pool-dispatch skill into each CLI
  session/            chat sessions, worker output formatting, saved sessions
  pty/                node-pty in a helper process (your system Node, not VS Code's Electron ABI)
  webview/            React UI (settings/ holds the settings window)
skills/pool-dispatch/ the skill shipped to orchestrators
```
