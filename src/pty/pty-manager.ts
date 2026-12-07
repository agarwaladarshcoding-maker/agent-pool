import * as cp from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';

export interface SpawnPtyOptions {
  id: string;
  file: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  omitEnv?: string[];
  cols?: number;
  rows?: number;
}

type HelperEvent =
  | { type: 'ready' }
  | { type: 'data'; id: string; data: string }
  | { type: 'process'; id: string; name: string }
  | { type: 'exit'; id: string; exitCode: number; signal?: number }
  | { type: 'error'; id?: string; message: string };

export function resolveNodeBinary(): string {
  const candidates = [
    process.env.AGENT_POOL_NODE_PATH,
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/usr/bin/node',
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  try {
    const shell = process.env.SHELL || '/bin/zsh';
    const found = cp.execFileSync(shell, ['-lc', 'which node'], {
      encoding: 'utf8',
      timeout: 2000,
    }).trim();
    if (found && fs.existsSync(found)) {
      return found;
    }
  } catch {
    // fallback below
  }

  return 'node';
}

export class PtyManager extends EventEmitter {
  private helper: cp.ChildProcess | null = null;
  private readyPromise: Promise<void> | null = null;
  private readonly helperScriptPath: string;
  /** Terminals started and not yet exited, so they can be ended if the helper dies. */
  private readonly live = new Set<string>();

  constructor(extensionPath: string) {
    super();
    const adjacent = path.join(__dirname, 'pty-helper.js');
    this.helperScriptPath = fs.existsSync(adjacent)
      ? adjacent
      : path.join(extensionPath, 'out', 'pty', 'pty-helper.js');
  }

  private ensureStarted(): Promise<void> {
    if (this.helper && this.readyPromise) {
      return this.readyPromise;
    }

    const nodeBin = resolveNodeBinary();
    const child = cp.spawn(nodeBin, [this.helperScriptPath], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env },
    });
    this.helper = child;

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;

      const onMessage = (msg: HelperEvent) => {
        if (msg.type === 'ready' && !settled) {
          settled = true;
          resolve();
          return;
        }
        if (msg.type === 'data') {
          this.emit('data', msg.id, msg.data);
        } else if (msg.type === 'process') {
          this.emit('process', msg.id, msg.name);
        } else if (msg.type === 'exit') {
          this.live.delete(msg.id);
          this.emit('exit', msg.id, msg.exitCode, msg.signal);
        } else if (msg.type === 'error') {
          this.reportError(new Error(msg.message), msg.id);
        }
      };

      child.on('message', onMessage);
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8').trim();
        if (text) {
          this.emit('stderr', text);
        }
      });
      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
        this.reportError(err);
      });
      child.on('exit', (code) => {
        this.helper = null;
        this.readyPromise = null;
        if (!settled) {
          settled = true;
          reject(new Error(`PTY helper exited early with code ${code}`));
        }
        // Every terminal died with the helper: say so, so no worker waits forever.
        for (const id of [...this.live]) {
          this.live.delete(id);
          this.emit('exit', id, -1);
        }
      });
    });

    return this.readyPromise;
  }

  /** An unhandled 'error' event would throw in the extension host, so only emit it when heard. */
  private reportError(err: Error, id?: string): void {
    if (this.listenerCount('error') > 0) this.emit('error', err, id);
    else console.error(`[Agent Pool] terminal ${id ?? 'helper'} error:`, err.message);
  }

  async spawn(opts: SpawnPtyOptions): Promise<void> {
    await this.ensureStarted();
    this.live.add(opts.id);
    const mergedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) {
        mergedEnv[k] = v;
      }
    }
    if (opts.env) {
      Object.assign(mergedEnv, opts.env);
    }
    if (opts.omitEnv) {
      for (const key of opts.omitEnv) {
        delete mergedEnv[key];
      }
    }
    mergedEnv.TERM = mergedEnv.TERM || 'xterm-256color';
    mergedEnv.COLORTERM = mergedEnv.COLORTERM || 'truecolor';

    this.helper?.send({
      type: 'spawn',
      id: opts.id,
      file: opts.file,
      args: opts.args,
      cwd: opts.cwd,
      env: mergedEnv,
      cols: opts.cols ?? 80,
      rows: opts.rows ?? 24,
    });
  }

  write(id: string, data: string): void {
    this.helper?.send({ type: 'write', id, data });
  }

  resize(id: string, cols: number, rows: number): void {
    this.helper?.send({ type: 'resize', id, cols, rows });
  }

  kill(id: string): void {
    this.helper?.send({ type: 'kill', id });
  }

  dispose(): void {
    if (this.helper) {
      this.helper.disconnect();
      this.helper.kill();
      this.helper = null;
      this.readyPromise = null;
    }
  }
}
