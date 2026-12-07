import * as fs from 'fs';
import * as path from 'path';
import * as pty from 'node-pty';

type HelperCommand =
  | {
      type: 'spawn';
      id: string;
      file: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      cols: number;
      rows: number;
    }
  | { type: 'write'; id: string; data: string }
  | { type: 'resize'; id: string; cols: number; rows: number }
  | { type: 'kill'; id: string };

type HelperEvent =
  | { type: 'ready' }
  | { type: 'data'; id: string; data: string }
  | { type: 'process'; id: string; name: string }
  | { type: 'exit'; id: string; exitCode: number; signal?: number }
  | { type: 'error'; id?: string; message: string };

interface TerminalEntry {
  term: pty.IPty;
  lastProcess?: string;
}

const PROCESS_POLL_MS = 1000;
const terminals = new Map<string, TerminalEntry>();

function ensureSpawnHelperExecutable(): void {
  try {
    const ptyPkgDir = path.dirname(require.resolve('node-pty/package.json'));
    const platformArch = `${process.platform}-${process.arch}`;
    const helperPath = path.join(ptyPkgDir, 'prebuilds', platformArch, 'spawn-helper');
    if (fs.existsSync(helperPath)) {
      const stat = fs.statSync(helperPath);
      if ((stat.mode & 0o111) === 0) {
        fs.chmodSync(helperPath, stat.mode | 0o755);
      }
    }
  } catch {
    // Ignore if layout differs; pty.spawn will surface any real error.
  }
}

function send(event: HelperEvent): void {
  if (typeof process.send === 'function') {
    process.send(event);
  }
}

function pollProcesses(): void {
  for (const [id, entry] of terminals) {
    let name: string;
    try {
      name = entry.term.process;
    } catch {
      continue;
    }
    if (name && name !== entry.lastProcess) {
      entry.lastProcess = name;
      send({ type: 'process', id, name });
    }
  }
}

const processTimer = setInterval(pollProcesses, PROCESS_POLL_MS);
processTimer.unref();

ensureSpawnHelperExecutable();

process.on('message', (msg: HelperCommand) => {
  try {
    switch (msg.type) {
      case 'spawn': {
        const term = pty.spawn(msg.file, msg.args, {
          name: 'xterm-256color',
          cols: Math.max(10, msg.cols || 80),
          rows: Math.max(4, msg.rows || 24),
          cwd: msg.cwd,
          env: msg.env,
        });
        terminals.set(msg.id, { term });

        term.onData((data) => {
          send({ type: 'data', id: msg.id, data });
        });

        term.onExit(({ exitCode, signal }) => {
          terminals.delete(msg.id);
          send({ type: 'exit', id: msg.id, exitCode, signal });
        });
        break;
      }
      case 'write': {
        terminals.get(msg.id)?.term.write(msg.data);
        break;
      }
      case 'resize': {
        const cols = Math.max(10, msg.cols);
        const rows = Math.max(4, msg.rows);
        terminals.get(msg.id)?.term.resize(cols, rows);
        break;
      }
      case 'kill': {
        const entry = terminals.get(msg.id);
        if (entry) {
          terminals.delete(msg.id);
          entry.term.kill();
        }
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    send({ type: 'error', id: 'id' in msg ? msg.id : undefined, message });
    // A spawn that never started must still end, or whoever waits on it waits forever.
    if (msg.type === 'spawn') {
      send({ type: 'data', id: msg.id, data: `\r\n[Agent Pool] could not start ${msg.file}: ${message}\r\n` });
      send({ type: 'exit', id: msg.id, exitCode: -1 });
    }
  }
});

process.on('disconnect', () => {
  clearInterval(processTimer);
  for (const entry of terminals.values()) {
    try {
      entry.term.kill();
    } catch {
      // ignore
    }
  }
  terminals.clear();
  process.exit(0);
});

send({ type: 'ready' });
