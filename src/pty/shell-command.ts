/**
 * POSIX shell command construction and exit-marker filtering for terminal sessions.
 */

export const EXIT_MARKER_PREFIX = '\x1b]633;AgentPoolExit;';

/** Wraps an argument in POSIX single quotes so spaces, quotes, $, backticks and newlines stay literal. */
export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Joins argv with POSIX single-quote quoting. */
export function shellJoin(args: readonly string[]): string {
  return args.map(shellQuote).join(' ');
}

const SAFE_DISPLAY_WORD = /^[A-Za-z0-9_./:=+-]+$/;

/** Formats a command cleanly for display in a terminal card, quoting only tokens that need it. */
export function formatDisplayCommand(binary: string, args: readonly string[]): string {
  return [binary, ...args]
    .map((token) => (SAFE_DISPLAY_WORD.test(token) ? token : shellQuote(token)))
    .join(' ');
}

/** Collapses whitespace and truncates a worker task so the visible command line stays compact. */
export function abbreviateTask(task: string, maxLen = 60): string {
  const singleLine = task.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function resolvePosixShell(envShell = process.env.SHELL): string {
  const trimmed = envShell?.trim();
  return trimmed || '/bin/zsh';
}

export interface OrchestratorShellOptions {
  shell: string;
  bin: string;
  args: readonly string[];
  displayBin: string;
  displayArgs: readonly string[];
  poolDir: string;
}

/**
 * Builds `$SHELL -l -i -c '...'` for the orchestrator card: prints a compact `$ <cmd>` line,
 * puts the pool shim dir first in PATH, runs the CLI (trapping INT so Ctrl-C doesn't abort `-c`),
 * emits an invisible OSC exit marker carrying `$?`, and `exec`s into an interactive login shell.
 */
export function buildOrchestratorShellCommand(opts: OrchestratorShellOptions): { file: string; args: string[] } {
  const quotedPoolDir = shellQuote(opts.poolDir);
  const pathExport = `export PATH=${quotedPoolDir}:"$PATH"`;
  const visibleLine = `$ ${formatDisplayCommand(opts.displayBin, opts.displayArgs)}`;
  const printVisible = `printf '\\033[90m%s\\033[0m\\r\\n' ${shellQuote(visibleLine)}`;
  const cmd = shellJoin([opts.bin, ...opts.args]);
  const printMarker = `printf '\\033]633;AgentPoolExit;%d\\007' "$?"`;
  const execShell = `exec ${shellQuote(opts.shell)} -l -i`;
  const script = `${printVisible}; ${pathExport}; trap ':' INT; ${cmd}; ${printMarker}; trap - INT; ${pathExport}; ${execShell}`;
  return { file: opts.shell, args: ['-l', '-i', '-c', script] };
}

/** Builds `$SHELL -l -c '<cmd>'` for a one-shot worker (non-interactive, preserves CLI exit code). */
export function buildWorkerShellCommand(opts: {
  shell: string;
  bin: string;
  args: readonly string[];
}): { file: string; args: string[] } {
  return { file: opts.shell, args: ['-l', '-c', shellJoin([opts.bin, ...opts.args])] };
}

/**
 * Stateful stream filter that strips `\x1b]633;AgentPoolExit;<code>\x07` markers from PTY chunks,
 * buffering an ambiguous trailing prefix across chunk boundaries.
 */
export class ExitMarkerFilter {
  private pending = '';

  public feed(chunk: string): { text: string; exitCodes: number[] } {
    const input = this.pending + chunk;
    this.pending = '';
    const exitCodes: number[] = [];
    let text = '';
    let pos = 0;

    while (pos < input.length) {
      const esc = input.indexOf('\x1b', pos);
      if (esc === -1) {
        text += input.slice(pos);
        break;
      }

      text += input.slice(pos, esc);
      const rest = input.slice(esc);

      if (rest.length < EXIT_MARKER_PREFIX.length) {
        if (EXIT_MARKER_PREFIX.startsWith(rest)) {
          this.pending = rest;
          break;
        }
        text += '\x1b';
        pos = esc + 1;
        continue;
      }

      if (!rest.startsWith(EXIT_MARKER_PREFIX)) {
        text += '\x1b';
        pos = esc + 1;
        continue;
      }

      const afterPrefix = rest.slice(EXIT_MARKER_PREFIX.length);
      const match = /^(-?\d+)\x07/.exec(afterPrefix);
      if (match) {
        const code = Number(match[1]);
        if (Number.isInteger(code)) {
          exitCodes.push(code);
        }
        pos = esc + EXIT_MARKER_PREFIX.length + match[0].length;
        continue;
      }

      if (/^-?\d*$/.test(afterPrefix) && afterPrefix.length <= 12) {
        this.pending = rest;
        break;
      }

      text += '\x1b';
      pos = esc + 1;
    }

    return { text, exitCodes };
  }

  public flush(): string {
    const tail = this.pending;
    this.pending = '';
    return tail;
  }
}
