# Agent Pool V1 — Build Report

## 1. Build Steps & Acceptance Results

| Item | Status | Evidence |
| --- | --- | --- |
| **Step 1: Skeleton** | **Passed** | `package.json` registers `agentPool.newChat` (`Agent Pool: New Chat`); `tsc` builds `out/extension.js`. |
| **Step 2: Real terminal** | **Passed** | `PtyManager` + `pty-helper.js` + `@xterm/xterm` (`FitAddon`). Verified `/bin/zsh` typing, ANSI color output (`\x1b[32m`), resize (`stty size` -> `30 100`), and exit code (`7`). |
| **Step 3: Canvas nodes** | **Passed (build + dual PTY); UI drag unverified in live GUI** | Fixed `560x340px` `TerminalNode` in `@xyflow/react` v13 with `dragHandle: '.terminal-drag-handle'` and `nodrag nopan nowheel` on the xterm container. Dual independent PTYs (`shell-1`, `shell-2`) verified. Interactive mouse drag in a live VS Code window was not run in this headless session. |
| **Step 4: New Chat form** | **Passed** | `NewChatForm.tsx` renders Orchestrator dropdown and Allowed Workers checkboxes with disabled/greyed-out states for uninstalled agents. Parallel `checkInstalledAgents()` finished in **747 ms** (`claude`, `agy`, `opencode`). |
| **Step 5: Spawn path (fake worker)** | **Passed** | Tested `PoolServer` + `pool` shim + `ChatSession` with a 3s fake worker script: disallowed worker rejected (`exit 1`, 0 worker nodes); allowed worker added `worker-1`, blocked `3620 ms`, had no `pool` on `PATH` and empty `POOL_SOCKET`/`POOL_NODE_ID`, auto-removed `worker-1`, and returned ANSI-stripped output + `[worker exit code: 0]`. |
| **Step 6 / Acceptance Pair 1 (`claude` -> `opencode`)** | **Passed (CLI/session harness)** | Live `ChatSession` run (`34s`): Claude Code received `--append-system-prompt`, spawned `worker-1` (`OpenCode`), OpenCode read `README.md` and exited `0`, `worker-1` was removed, and Claude reported OpenCode's summary. (In interactive mode on first run in the repo, Claude prompted once for folder trust before accepting input.) |
| **Step 6 / Acceptance Pair 2 (`agy` -> `claude`)** | **Passed (CLI/session harness)** | Live `ChatSession` run (`1m9s`): `agy` received the typed bootstrap message, acknowledged it, requested user confirmation (`Run this command?`) to run `pool spawn claude "..."`, spawned `worker-1` (`Claude Code`), `claude -p` read `README.md` and exited `0`, `worker-1` was removed, and `agy` reported Claude's summary. |
| **Visual VS Code UI check (Acceptance #2, #6)** | **Partial** | Canvas/form code compiled (`esbuild` + `tsc`) and `ChatSession` emitted exact single-orchestrator -> add-worker -> remove-worker event sequences; interactive mouse dragging and visual inspection inside a VS Code GUI window were not executed here. |

## 2. Confirmed Agent CLI Commands (`src/agents.ts`)

Verified directly via `--version` and `--help` (none are orchestrator-only):

| Agent | Binary | Version Command & Output | Interactive (Orchestrator) | One-Shot (Worker) |
| --- | --- | --- | --- | --- |
| **Claude Code** | `claude` | `claude --version` -> `2.1.337 (Claude Code)` | `claude --append-system-prompt "<bootstrap>"` | `claude -p "<task>"` |
| **Antigravity CLI** | `agy` | `agy --version` -> `1.5.25` | `agy` (receives typed bootstrap in PTY) | `agy -p "<task>"` |
| **OpenCode** | `opencode` | `opencode --version` -> `1.19.3` | `opencode` (receives typed bootstrap in PTY) | `opencode run "<task>"` |

## 3. Terminal Packaging (`node-pty` Helper Process)

`node-pty@1.1.0` uses a native addon (`pty.node`) built for system Node (`v26.4.0`, ABI 147). Loading `require('node-pty')` directly inside VS Code's Electron runtime (`Node v24.22.1`) failed with `Failed to load native module: pty.node`.

To avoid Electron ABI mismatches, the extension runs `node-pty` in a separate helper Node process (`out/pty-helper.js`) spawned with system `node` (`resolveNodeBinary()`) over Node IPC, and ensures `node-pty/prebuilds/darwin-arm64/spawn-helper` has `+x` permissions (needed because npm 11's `allow-scripts` skips `node-pty`'s `post-install.js`).

## 4. Permission Prompts Observed

- **Workers (read-only tasks):** `claude -p`, `agy -p`, and `opencode run` all completed `README.md` read/summarization tasks in one-shot PTY mode without hanging on permission prompts (`7.3s`/`19s`/`4.9s` baseline checks). Write or shell-executing worker tasks were not tested and may still prompt or be denied in default mode.
- **Orchestrators (interactive):** `claude` showed a one-time workspace trust prompt in the repo directory, and `agy` prompted the user (`Run this command?`) before executing `pool spawn ...`. Both work naturally inside the interactive orchestrator PTY when the user responds.

## 5. What to Build Next (In Order)

1. **Interactive VS Code GUI smoke test:** Open the Extension Development Host (`code --extensionDevelopmentPath=...`) to visually verify New Chat form styling, title-bar dragging vs xterm text selection, and arrow tracking during live spawns.
2. **Worker permission-mode handling:** Decide per-agent non-interactive permission flags (or timeout/cancel UI) so workers executing edits or shell commands cannot hang indefinitely in `pool spawn`.
3. **Orchestrator bootstrap polish:** Wait for interactive prompt readiness explicitly (or suppress echoing noise) before typing bootstrap instructions into TUI agents (`agy`, `opencode`), and handle Claude's workspace trust prompt cleanly.
4. **Spawn UX & safety controls:** Add worker cancel/kill support, configurable timeouts, and concurrent worker limits.
