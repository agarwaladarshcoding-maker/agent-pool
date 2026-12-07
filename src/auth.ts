import type * as vscode from 'vscode';

export type AccountProvider = 'anthropic' | 'openai' | 'google' | 'cline' | 'opencode' | 'custom';

/** Account metadata. The credential itself lives in VS Code SecretStorage, never here. */
export interface Account {
  id: string;
  name: string;
  provider: AccountProvider;
  loggedIn: boolean;
  lastLogin?: number;
  createdAt: number;
}

export interface AddAccountInput {
  name: string;
  provider: AccountProvider;
  credential: string;
}

const STORAGE_KEY = 'agentPool.accounts.v2';
const LEGACY_KEY = 'agentPool.accounts.v1';
const secretKey = (id: string) => `agentPool.account.${id}`;
const PROVIDERS: AccountProvider[] = ['anthropic', 'openai', 'google', 'cline', 'opencode', 'custom'];

export class AccountStore {
  constructor(
    private readonly state: vscode.Memento,
    private readonly secrets: vscode.SecretStorage
  ) {}

  /** Moves v1 accounts (which stored credentials in plain workspaceState) into SecretStorage. */
  public async migrate(): Promise<void> {
    const legacy = this.state.get<(Account & { credential?: string })[]>(LEGACY_KEY);
    if (!legacy) return;
    const migrated: Account[] = [];
    for (const { credential, ...acct } of legacy) {
      if (credential) await this.secrets.store(secretKey(acct.id), credential);
      migrated.push(acct);
    }
    await this.state.update(STORAGE_KEY, [...this.list(), ...migrated]);
    await this.state.update(LEGACY_KEY, undefined);
  }

  public list(): Account[] {
    return this.state.get<Account[]>(STORAGE_KEY, []);
  }

  public getCredential(id: string): Thenable<string | undefined> {
    return this.secrets.get(secretKey(id));
  }

  public async add(input: AddAccountInput): Promise<Account | undefined> {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const credential = typeof input.credential === 'string' ? input.credential.trim() : '';
    if (!name || !credential || !PROVIDERS.includes(input.provider)) return undefined;

    const now = Date.now();
    const account: Account = {
      id: `acc-${now}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      provider: input.provider,
      loggedIn: false,
      createdAt: now,
    };
    await this.secrets.store(secretKey(account.id), credential);
    await this.state.update(STORAGE_KEY, [...this.list(), account]);
    return account;
  }

  /** Logs in one account; any other account for the same provider is logged out. */
  public async login(id: string): Promise<Account | undefined> {
    const target = this.list().find((a) => a.id === id);
    if (!target) return undefined;
    const now = Date.now();
    const next = this.list().map((a) =>
      a.id === id
        ? { ...a, loggedIn: true, lastLogin: now }
        : a.provider === target.provider
          ? { ...a, loggedIn: false }
          : a
    );
    await this.state.update(STORAGE_KEY, next);
    return next.find((a) => a.id === id);
  }

  public async logout(id: string): Promise<Account | undefined> {
    let found: Account | undefined;
    const next = this.list().map((a) => (a.id === id ? (found = { ...a, loggedIn: false }) : a));
    if (!found) return undefined;
    await this.state.update(STORAGE_KEY, next);
    return found;
  }

  public async remove(id: string): Promise<boolean> {
    const all = this.list();
    if (!all.some((a) => a.id === id)) return false;
    await this.secrets.delete(secretKey(id));
    await this.state.update(STORAGE_KEY, all.filter((a) => a.id !== id));
    return true;
  }
}
