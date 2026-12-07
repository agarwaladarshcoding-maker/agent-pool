import * as path from 'path';
import type * as vscode from 'vscode';
import type { PersistedSession } from '../protocol';

export type { PersistedSession };

const STORAGE_KEY = 'agentPool.sessions.v1';

/** One spelling per folder, so `/x`, `/x/` and `/x/./` list the same sessions. */
export const folderKey = (dir: string): string => path.resolve(dir);

/**
 * Saved sessions, keyed by the folder they were started in.
 *
 * They live in global storage, not workspace storage: VS Code gives the same folder a different
 * workspace store when it is opened through a .code-workspace file or a remote, and the
 * sessions would seem to vanish. Each folder still sees only its own sessions.
 */
export class SessionStore {
  constructor(private readonly state: vscode.Memento) {}

  private all(): PersistedSession[] {
    const raw = this.state.get<unknown>(STORAGE_KEY, []);
    return Array.isArray(raw) ? (raw as PersistedSession[]) : [];
  }

  private save(next: PersistedSession[]): Thenable<void> {
    return this.state.update(STORAGE_KEY, next);
  }

  public listForWorkspace(workspacePath: string): PersistedSession[] {
    const key = folderKey(workspacePath);
    return this.all().filter((s) => typeof s.workspacePath === 'string' && folderKey(s.workspacePath) === key);
  }

  public getById(id: string): PersistedSession | undefined {
    return this.all().find((s) => s.id === id);
  }

  public async upsert(session: PersistedSession): Promise<void> {
    const all = this.all();
    const idx = all.findIndex((s) => s.id === session.id);
    await this.save(idx >= 0 ? all.map((s, i) => (i === idx ? session : s)) : [...all, session]);
  }

  public async update(id: string, patch: Partial<PersistedSession>): Promise<void> {
    const all = this.all();
    const idx = all.findIndex((s) => s.id === id);
    if (idx === -1) return;
    const next = [...all];
    next[idx] = { ...next[idx], ...patch, id };
    await this.save(next);
  }

  public async remove(id: string): Promise<void> {
    await this.save(this.all().filter((s) => s.id !== id));
  }

  /**
   * Moves sessions saved by older builds in this window's workspace storage into global
   * storage, once. Sessions already in global storage win on an id clash.
   */
  public async migrateFrom(legacy: vscode.Memento): Promise<number> {
    const old = legacy.get<unknown>(STORAGE_KEY);
    if (!Array.isArray(old) || old.length === 0) return 0;
    const all = this.all();
    const known = new Set(all.map((s) => s.id));
    const moved = (old as PersistedSession[]).filter((s) => s && typeof s.id === 'string' && !known.has(s.id));
    if (moved.length) await this.save([...all, ...moved]);
    await legacy.update(STORAGE_KEY, undefined);
    return moved.length;
  }
}
