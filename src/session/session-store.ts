import type * as vscode from 'vscode';
import type { PersistedSession } from '../protocol';

export type { PersistedSession };

const STORAGE_KEY = 'agentPool.sessions.v1';

export class SessionStore {
  private readonly state: vscode.Memento;

  constructor(state: vscode.Memento) {
    this.state = state;
  }

  public listForWorkspace(workspacePath: string): PersistedSession[] {
    const all = this.state.get<PersistedSession[]>(STORAGE_KEY, []);
    return all.filter((s) => s.workspacePath === workspacePath);
  }

  public getById(id: string): PersistedSession | undefined {
    const all = this.state.get<PersistedSession[]>(STORAGE_KEY, []);
    return all.find((s) => s.id === id);
  }

  public async upsert(session: PersistedSession): Promise<void> {
    const all = this.state.get<PersistedSession[]>(STORAGE_KEY, []);
    const idx = all.findIndex((s) => s.id === session.id);
    const next = [...all];
    if (idx >= 0) {
      next[idx] = session;
    } else {
      next.push(session);
    }
    await this.state.update(STORAGE_KEY, next);
  }

  public async update(id: string, patch: Partial<PersistedSession>): Promise<void> {
    const all = this.state.get<PersistedSession[]>(STORAGE_KEY, []);
    const idx = all.findIndex((s) => s.id === id);
    if (idx === -1) return;
    const next = [...all];
    next[idx] = { ...next[idx], ...patch };
    await this.state.update(STORAGE_KEY, next);
  }

  public async remove(id: string): Promise<void> {
    const all = this.state.get<PersistedSession[]>(STORAGE_KEY, []);
    const next = all.filter((s) => s.id !== id);
    await this.state.update(STORAGE_KEY, next);
  }
}
