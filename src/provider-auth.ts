import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as vscode from 'vscode';
import { AGENTS, AGENT_LIST, type AgentId, buildAugmentedPath, resolveAgentBinary } from './agents';
import { stripAnsi } from './strip-ansi';

/**
 * Provider sign-in, done the way T3 Code does it (apps/server/src/provider/ClaudeAuth.ts, MIT):
 * Agent Pool never reads, stores or forwards provider credentials. It runs each CLI's own
 * login/logout and reports what the CLI's own status command says.
 */

export type AuthStatus = 'checking' | 'signedIn' | 'signedOut' | 'unknown' | 'notInstalled' | 'error';

export interface ProviderAuthState {
  id: AgentId;
  displayName: string;
  status: AuthStatus;
  /** Short human text, e.g. "Claude subscription · max" or "2 credentials". */
  detail?: string;
  email?: string;
  signInMethods: { id: string; label: string }[];
  canSignOut: boolean;
  /** True while a sign-in/sign-out terminal we opened is still running. */
  busy: boolean;
}

interface ProbeResult {
  status: AuthStatus;
  detail?: string;
  email?: string;
}

interface Controller {
  probe(run: RunFn): Promise<ProbeResult>;
  /** Sign-in methods; the id is passed back to signInArgs. A single method has no picker. */
  signInMethods: { id: string; label: string }[];
  signInArgs(methodId: string): string[];
  /** Sign-out. `interactive` runs it in a terminal; otherwise it runs headless after a confirm. */
  signOut?: { args: string[]; interactive: boolean };
}

type RunFn = (args: string[]) => Promise<{ code: number; stdout: string }>;

const STATUS_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const CONTROLLERS: Record<AgentId, Controller> = {
  claude: {
    async probe(run) {
      const { code, stdout } = await run(['auth', 'status', '--json']);
      if (code !== 0 && !stdout.trim()) return { status: 'signedOut' };
      try {
        const s = JSON.parse(stdout) as {
          loggedIn?: unknown;
          authMethod?: unknown;
          subscriptionType?: unknown;
          email?: unknown;
        };
        if (s.loggedIn !== true) return { status: 'signedOut' };
        const method = s.authMethod === 'claude.ai' ? 'Claude subscription' : 'Anthropic Console';
        const plan = typeof s.subscriptionType === 'string' && s.subscriptionType ? ` · ${s.subscriptionType}` : '';
        return {
          status: 'signedIn',
          detail: method + plan,
          email: typeof s.email === 'string' ? s.email : undefined,
        };
      } catch {
        return { status: 'error', detail: 'Could not read `claude auth status`.' };
      }
    },
    signInMethods: [
      { id: 'claudeai', label: 'Claude subscription' },
      { id: 'console', label: 'Anthropic Console' },
      { id: 'sso', label: 'Single sign-on' },
    ],
    signInArgs: (m) => ['auth', 'login', `--${m}`],
    signOut: { args: ['auth', 'logout'], interactive: false },
  },
  opencode: {
    async probe(run) {
      const { code, stdout } = await run(['auth', 'list']);
      if (code !== 0) return { status: 'error', detail: 'Could not read `opencode auth list`.' };
      const match = stripAnsi(stdout).match(/(\d+)\s+credentials?\b/i);
      const n = match ? Number(match[1]) : 0;
      return n > 0
        ? { status: 'signedIn', detail: `${n} credential${n === 1 ? '' : 's'}` }
        : { status: 'signedOut' };
    },
    signInMethods: [{ id: 'default', label: 'OpenCode' }],
    signInArgs: () => ['auth', 'login'],
    // Asks which provider to sign out of, so it needs a terminal.
    signOut: { args: ['auth', 'logout'], interactive: true },
  },
  muse: {
    // Muse has no sign-in status command (T3 Code reports it as unknown too).
    probe: async () => ({ status: 'unknown', detail: 'Muse has no status command. Use the CLI to sign in.' }),
    signInMethods: [{ id: 'default', label: 'Meta account' }],
    signInArgs: () => ['login'],
    signOut: { args: ['logout'], interactive: false },
  },
  cline: {
    probe: async () => ({ status: 'unknown', detail: 'Cline has no status command. Sign in to choose a provider.' }),
    signInMethods: [{ id: 'default', label: 'Cline' }],
    signInArgs: () => ['auth'],
  },
  agy: {
    probe: async () => ({ status: 'unknown', detail: 'Managed by Antigravity. Sign in from the agy CLI.' }),
    signInMethods: [{ id: 'default', label: 'Antigravity' }],
    signInArgs: () => [],
  },
};

const cliEnv = () => ({ ...process.env, PATH: buildAugmentedPath() });

/** Runs a short status command: argument array (no shell), time and output limits. */
function runCli(binary: string): RunFn {
  return (args) =>
    new Promise((resolve) => {
      cp.execFile(
        binary,
        args,
        { cwd: os.homedir(), env: cliEnv(), timeout: STATUS_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
        (err, stdout) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
          resolve({ code, stdout: String(stdout ?? '') });
        }
      );
    });
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export class ProviderAuthService implements vscode.Disposable {
  private readonly states = new Map<AgentId, ProviderAuthState>();
  private readonly terminals = new Map<vscode.Terminal, AgentId>();
  private readonly probing = new Map<AgentId, Promise<void>>();
  private readonly disposables: vscode.Disposable[] = [];
  private disposed = false;

  constructor(private readonly onChange: (states: ProviderAuthState[]) => void) {
    for (const agent of AGENT_LIST) {
      const c = CONTROLLERS[agent.id];
      this.states.set(agent.id, {
        id: agent.id,
        displayName: agent.displayName,
        status: 'checking',
        signInMethods: c.signInMethods,
        canSignOut: Boolean(c.signOut),
        busy: false,
      });
    }
    this.disposables.push(
      vscode.window.onDidCloseTerminal((t) => {
        const id = this.terminals.get(t);
        if (!id) return;
        this.terminals.delete(t);
        this.patch(id, { busy: false });
        void this.probe(id);
      })
    );
  }

  public list(): ProviderAuthState[] {
    return AGENT_LIST.map((a) => this.states.get(a.id)!);
  }

  public probeAll(): Promise<void> {
    return Promise.all(AGENT_LIST.map((a) => this.probe(a.id))).then(() => undefined);
  }

  /** Re-checks one provider; concurrent calls for the same provider share one run. */
  public probe(id: AgentId): Promise<void> {
    const pending = this.probing.get(id);
    if (pending) return pending;
    const run = (async () => {
      this.patch(id, { status: 'checking' });
      const binary = resolveAgentBinary(AGENTS[id].binary);
      if (!isExecutable(binary)) {
        this.patch(id, { status: 'notInstalled', detail: undefined, email: undefined });
        return;
      }
      try {
        const result = await CONTROLLERS[id].probe(runCli(binary));
        this.patch(id, { detail: undefined, email: undefined, ...result });
      } catch (err) {
        console.error(`[Agent Pool] ${id} auth probe failed`, err);
        this.patch(id, { status: 'error', detail: 'Status check failed.', email: undefined });
      }
    })().finally(() => this.probing.delete(id));
    this.probing.set(id, run);
    return run;
  }

  public signIn(id: AgentId, methodId: unknown): void {
    const c = CONTROLLERS[id];
    const method = c.signInMethods.find((m) => m.id === methodId) ?? c.signInMethods[0];
    this.openTerminal(id, `Sign in: ${AGENTS[id].displayName}`, c.signInArgs(method.id));
  }

  public async signOut(id: AgentId): Promise<void> {
    const signOut = CONTROLLERS[id].signOut;
    if (!signOut) return;
    const name = AGENTS[id].displayName;
    const choice = await vscode.window.showWarningMessage(
      `Sign out of ${name}?`,
      { modal: true, detail: `This signs the ${name} CLI out everywhere it is used on this machine, not just in Agent Pool.` },
      'Sign out'
    );
    if (choice !== 'Sign out') return;
    if (signOut.interactive) {
      this.openTerminal(id, `Sign out: ${name}`, signOut.args);
      return;
    }
    this.patch(id, { busy: true });
    const { code } = await runCli(resolveAgentBinary(AGENTS[id].binary))(signOut.args);
    this.patch(id, { busy: false });
    if (code !== 0) void vscode.window.showErrorMessage(`Agent Pool: ${name} sign-out failed (exit ${code}).`);
    await this.probe(id);
  }

  /** Runs the CLI's own interactive flow in a terminal, so its tokens never pass through us. */
  private openTerminal(id: AgentId, name: string, args: string[]): void {
    for (const [t, owner] of this.terminals) {
      if (owner === id) {
        t.show();
        return;
      }
    }
    const terminal = vscode.window.createTerminal({
      name,
      shellPath: resolveAgentBinary(AGENTS[id].binary),
      shellArgs: args,
      cwd: os.homedir(),
      env: { PATH: buildAugmentedPath() },
    });
    this.terminals.set(terminal, id);
    this.patch(id, { busy: true });
    terminal.show();
  }

  private patch(id: AgentId, patch: Partial<ProviderAuthState>): void {
    const current = this.states.get(id);
    if (!current || this.disposed) return; // a probe can finish after the panel closed
    this.states.set(id, { ...current, ...patch });
    this.onChange(this.list());
  }

  public dispose(): void {
    this.disposed = true;
    for (const d of this.disposables) d.dispose();
    this.terminals.clear();
  }
}
