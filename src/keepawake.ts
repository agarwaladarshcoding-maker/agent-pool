import * as childProcess from 'child_process';
import type { KeepAwakeState } from './protocol';

export interface KeepAwakeChild {
  on(event: 'exit' | 'error', listener: (...args: unknown[]) => void): this;
  kill(signal?: NodeJS.Signals | number): boolean | void;
}

export type KeepAwakeSpawn = (
  command: string,
  args: readonly string[],
  options: { stdio: 'ignore' }
) => KeepAwakeChild;

export interface KeepAwakeOptions {
  spawn?: KeepAwakeSpawn;
  platform?: NodeJS.Platform;
}

/**
 * Prevents macOS from sleeping while a session runs, by spawning `/usr/bin/caffeinate`.
 * No-ops on other platforms where caffeinate does not exist.
 */
export class KeepAwake {
  private readonly spawnFn: KeepAwakeSpawn;
  private readonly supported: boolean;
  private child: KeepAwakeChild | null = null;
  private endsAt: number | null = null;
  private readonly listeners = new Set<(state: KeepAwakeState) => void>();

  constructor(options: KeepAwakeOptions = {}) {
    this.spawnFn = options.spawn ?? childProcess.spawn;
    this.supported = (options.platform ?? process.platform) === 'darwin';
  }

  state(): KeepAwakeState {
    return { endsAt: this.endsAt, supported: this.supported };
  }

  onChange(listener: (state: KeepAwakeState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(minutes: number): void {
    if (!this.supported || !Number.isFinite(minutes) || minutes <= 0) return;

    this.killChild();

    const seconds = Math.round(minutes * 60);
    let child: KeepAwakeChild;
    try {
      child = this.spawnFn('/usr/bin/caffeinate', ['-dimsu', '-t', String(seconds)], { stdio: 'ignore' });
    } catch {
      this.endsAt = null;
      this.notify();
      return;
    }

    this.child = child;
    this.endsAt = Date.now() + minutes * 60_000;

    const onDone = () => {
      if (this.child !== child) return;
      this.child = null;
      this.endsAt = null;
      this.notify();
    };
    child.on('exit', onDone);
    child.on('error', onDone);

    this.notify();
  }

  stop(): void {
    const wasActive = this.child !== null || this.endsAt !== null;
    this.killChild();
    this.endsAt = null;
    if (wasActive) this.notify();
  }

  dispose(): void {
    try {
      this.stop();
    } catch {
      // Never throw during extension deactivation.
    }
    this.listeners.clear();
  }

  private killChild(): void {
    const prev = this.child;
    this.child = null;
    if (!prev) return;
    try {
      prev.kill('SIGTERM');
    } catch {
      // Process may have already exited.
    }
  }

  private notify(): void {
    const snapshot = this.state();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
