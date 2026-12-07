# Agent Pool

A VS Code extension for running coding-agent CLIs side by side. You pick an **orchestrator**
agent; it can hand tasks to **worker** agents, and you watch every one of them in a live terminal
or on a map of who started whom.

## Supported agents

| Agent | CLI | Orchestrator | Worker (one-shot) |
|---|---|---|---|
| Claude Code | `claude` | interactive, bootstrap via `--append-system-prompt` | `claude -p` |
| OpenCode | `opencode` | interactive | `opencode run` |
| Antigravity | `agy` | interactive | `agy -p` |
| Cline | `cline` | `cline --tui` | `cline --plan --auto-approve true` (read-only) |
| Muse Code | `muse` | interactive | `muse exec` |

Agents that aren't on your `PATH` are shown as not installed and can't be picked.

## Sign-in

Agent Pool **never stores provider credentials**. Each CLI keeps its own login. Settings → Providers
shows what each CLI's own status command reports, and **Sign in / Sign out** run the CLI's own
login/logout in a VS Code terminal (`claude auth login`, `opencode auth login`, `muse login`,
`cline auth`). Sign-in status is only available for Claude Code and OpenCode; the others report
"unknown". This approach follows [T3 Code](https://github.com/pingdotgg/t3code) (MIT).

## Using it

1. Open a folder, run **Agent Pool: New Chat** from the Command Palette.
2. Pick an orchestrator and the workers it may start, then type a task.
3. Sessions are saved per folder. The **⋯** menu on a session renames, archives or deletes it;
   archived sessions can be restored from **Settings → Archived**.
4. **Settings** (bottom-left) has General (defaults, confirmations), Providers and Archived.

## Development

```bash
npm install
npm run compile   # host + webview typecheck, then bundle the webview
npm test          # node:test unit tests (protocol, settings, sessions, provider status parsing)
```

Press **F5** in VS Code to launch an Extension Development Host.

- `src/extension.ts`: the extension host: panel, message handling, sessions
- `src/protocol.ts`: every host ↔ webview message type, plus the single validator for webview input
- `src/agents.ts`: agent CLI definitions; `src/provider-auth.ts`: sign-in status and actions
- `src/settings.ts`, `src/session-store.ts`: typed, validated persistence
- `src/webview/`: React UI (`settings/` holds the settings window)

`node-pty` runs in a separate helper process (`src/pty-helper.ts`) using your system Node, so it
doesn't depend on VS Code's Electron ABI.
