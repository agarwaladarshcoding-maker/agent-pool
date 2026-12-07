import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AGENTS, AGENT_LIST, type AgentId, buildAugmentedPath, resolveAgentBinary } from './agents';
import { detectLimit } from './model-roster';
import { LIVE_CHECKS, PROBES, type LiveCheckResult, type RunFn } from './provider-info';
import type { PtyManager } from './pty-manager';
import type { AuthStatus, HealthResult, HostToWebview, ProviderAuthState, SignInFlow } from './protocol';
import { stripAnsi } from './strip-ansi';

export type { AuthStatus, ProviderAuthState };
export { parseClaudeStatus, parseOpencodeAuthList } from './provider-info';

/**
 * Provider sign-in, done in the app the way T3 Code and Antigravity do it: the CLI's own login
 * runs in a hidden PTY, the card shows the sign-in link, the device code or a field to paste the
 * browser's code back, and the CLI's output stays visible inline. Agent Pool never reads, stores
 * or forwards the resulting tokens: each CLI keeps its own sign-in.
 */

interface Controller {
  /** How this CLI authenticates, shown on the card. */
  authKind: string;
  signInMethods: { id: string; label: string }[];
  signInArgs(methodId: string): string[];
  signOut?: { args: string[]; interactive: boolean };
  /** Sent to the PTY instead of opening the link ourselves (the CLI opens the browser). */
  openKeystroke?: string;
  /** Re-check status while the flow runs, to finish when sign-in lands (TUIs that never exit). */
  pollWhileRunning: boolean;
}

const CONTROLLERS: Record<AgentId, Controller> = {
  claude: {
    authKind: 'Browser sign-in: Claude subscription, Anthropic Console or SSO.',
    signInMethods: [
      { id: 'claudeai', label: 'Claude subscription' },
      { id: 'console', label: 'Anthropic Console' },
      { id: 'sso', label: 'Single sign-on' },
    ],
    signInArgs: (m) => ['auth', 'login', `--${m}`],
    signOut: { args: ['auth', 'logout'], interactive: false },
    pollWhileRunning: true,
  },
  agy: {
    authKind: 'Google account sign-in in the browser.',
    signInMethods: [{ id: 'default', label: 'Google account' }],
    // agy has no login command: its TUI starts Google sign-in when signed out.
    signInArgs: () => [],
    pollWhileRunning: true,
  },
  opencode: {
    authKind: 'No account of its own: one credential per model provider (API key or OAuth).',
    signInMethods: [{ id: 'default', label: 'Add provider' }],
    signInArgs: () => ['auth', 'login'],
    signOut: { args: ['auth', 'logout'], interactive: true },
    pollWhileRunning: false,
  },
  cline: {
    authKind: 'Cline account in the browser, or an API key for another provider.',
    signInMethods: [{ id: 'default', label: 'Cline or provider key' }],
    signInArgs: () => ['auth'],
    pollWhileRunning: false,
  },
  muse: {
    authKind: 'Meta account: approve a device code in the browser.',
    signInMethods: [{ id: 'default', label: 'Meta account' }],
    signInArgs: () => ['login'],
    signOut: { args: ['logout'], interactive: false },
    openKeystroke: '\r',
    pollWhileRunning: true,
  },
};

const STATUS_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const FLOW_TIMEOUT_MS = 10 * 60_000;
const POLL_MS = 4000;
const SUCCESS_LINGER_MS = 6000;
const MAX_SCAN = 64 * 1024;
const LIVE_TIMEOUT_MS = 120_000;
const HEALTH_HISTORY = 12;
/** A model that hit a limit rests until a re-test passes, or this long at most. */
const COOLDOWN_MS = 30 * 60_000;
/** Statuses that mean the CLI can take work. */
const USABLE: AuthStatus[] = ['signedIn', 'ready'];

const URL_RE = /https?:\/\/[^\s"'<>`\u0007\u001b]+/g;
const DEVICE_CODE_RE = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/;
const PASTE_RE = /paste[^\n]{0,40}code|enter[^\n]{0,20}(authorization|verification) code/i;

/** Finds the sign-in link, device code and paste prompt in a CLI's login output. */
export function scanLoginOutput(raw: string): Pick<SignInFlow, 'url' | 'userCode' | 'needsCode'> {
  const out = stripAnsi(raw);
  const urls = (out.match(URL_RE) ?? [])
    .map((u) => u.replace(/[).,;:\]]+$/, ''))
    .filter((u) => !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(u));
  const url = urls[urls.length - 1];
  let userCode = out.match(DEVICE_CODE_RE)?.[1];
  if (!userCode && url) {
    const fromUrl = url.match(/[?&](?:user_code|code)=([A-Z0-9]{4}-[A-Z0-9]{4})\b/);
    userCode = fromUrl?.[1];
  }
  return { url, userCode, needsCode: PASTE_RE.test(out) };
}

const cliEnv = () => ({ ...process.env, PATH: buildAugmentedPath() });

/** Runs a short command: argument array (no shell), time and output limits, stdin closed. */
function runCli(binary: string): RunFn {
  return (args, timeoutMs = STATUS_TIMEOUT_MS, cwd = os.homedir()) =>
    new Promise((resolve) => {
      const child = cp.execFile(
        binary,
        args,
        { cwd, env: cliEnv(), timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
          resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        }
      );
      // Some CLIs wait for piped input until stdin closes.
      child.stdin?.end();
    });
}

/** An empty folder for live checks, so no CLI loads a project's files or instructions. */
let pingDir: string | undefined;
function getPingDir(): string {
  if (!pingDir || !fs.existsSync(pingDir)) pingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pool-health-'));
  return pingDir;
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

interface ActiveFlow {
  terminalId: string;
  output: string;
  startStatus: AuthStatus;
  cancelled: boolean;
  /** The CLI was asked to open the browser itself. */
  opened: boolean;
  timers: NodeJS.Timeout[];
}

export class ProviderAuthService implements vscode.Disposable {
  private readonly states = new Map<AgentId, ProviderAuthState>();
  private readonly flows = new Map<AgentId, ActiveFlow>();
  private readonly probing = new Map<AgentId, Promise<void>>();
  private flowCounter = 0;
  private disposed = false;
  private schedule?: { timer: NodeJS.Timeout; minutes: number; live: boolean };
  private readonly onPtyData = (id: string, data: string) => this.handleData(id, data);
  private readonly onPtyExit = (id: string, exitCode: number) => void this.handleExit(id, exitCode);

  constructor(
    private readonly pty: PtyManager,
    private readonly post: (msg: HostToWebview) => void
  ) {
    for (const agent of AGENT_LIST) {
      const c = CONTROLLERS[agent.id];
      this.states.set(agent.id, {
        id: agent.id,
        displayName: agent.displayName,
        status: 'checking',
        models: [],
        usage: [],
        authKind: c.authKind,
        signInMethods: c.signInMethods,
        canSignOut: Boolean(c.signOut),
        health: { running: false, history: [] },
        cooldowns: [],
      });
    }
    pty.on('data', this.onPtyData);
    pty.on('exit', this.onPtyExit);
  }

  public list(): ProviderAuthState[] {
    return AGENT_LIST.map((a) => this.states.get(a.id)!);
  }

  public ownsTerminal(terminalId: string): boolean {
    return terminalId.startsWith('auth:');
  }

  public probeAll(): Promise<void> {
    return Promise.all(AGENT_LIST.map((a) => this.probe(a.id))).then(() => undefined);
  }

  /** Re-checks one provider; concurrent calls share one run. `quiet` keeps the current pill. */
  public probe(id: AgentId, quiet = false): Promise<void> {
    const pending = this.probing.get(id);
    if (pending) return pending;
    const run = (async () => {
      if (!quiet) this.patch(id, { status: 'checking' });
      const binary = resolveAgentBinary(AGENTS[id].binary);
      if (!isExecutable(binary)) {
        this.patch(id, { status: 'notInstalled', detail: undefined, account: undefined, models: [], usage: [], credentials: undefined });
        return;
      }
      try {
        const r = await PROBES[id](runCli(binary));
        this.patch(id, {
          status: r.status,
          detail: r.detail,
          account: r.account,
          models: r.models ?? [],
          usage: r.usage ?? [],
          credentials: r.credentials,
          checkedAt: Date.now(),
        });
      } catch (err) {
        console.error(`[Agent Pool] ${id} auth probe failed`, err);
        this.patch(id, { status: 'error', detail: 'Status check failed.' });
      }
    })().finally(() => this.probing.delete(id));
    this.probing.set(id, run);
    return run;
  }

  /* ---------- health checks ---------- */

  /**
   * Schedules automatic health checks. Each tick re-reads every CLI's sign-in (free) and, when
   * `live` is on, also sends each usable CLI a tiny real request. 0 minutes turns them off.
   */
  public setSchedule(minutes: number, live: boolean): void {
    if (this.schedule?.minutes === minutes && this.schedule.live === live) return;
    if (this.schedule) clearInterval(this.schedule.timer);
    this.schedule = undefined;
    if (minutes > 0 && !this.disposed) {
      const ms = minutes * 60_000;
      const timer = setInterval(() => void this.runScheduled(), ms);
      this.schedule = { timer, minutes, live };
    }
    this.markNext();
  }

  /** A check started by hand: always live, for one provider or all. */
  public healthCheck(id?: AgentId): Promise<void> {
    const ids = id ? [id] : AGENT_LIST.map((a) => a.id);
    return Promise.all(ids.map((i) => this.checkOne(i, true, false))).then(() => this.markNext());
  }

  private async runScheduled(): Promise<void> {
    const live = Boolean(this.schedule?.live);
    await Promise.all(AGENT_LIST.map((a) => this.checkOne(a.id, live, true).then(() => this.retestCooldowns(a.id))));
    this.markNext();
  }

  /**
   * Called when a worker exits. If its output shows a quota, rate limit or missing model, that
   * model rests (left out of the pool) and the orchestrator gets the fresh options in the reply.
   */
  public reportWorkerExit(id: AgentId, model: string | undefined, exitCode: number, output: string): string | undefined {
    const reason = detectLimit(exitCode, output);
    if (!reason) return undefined;
    const now = Date.now();
    const key = model ?? '';
    const state = this.states.get(id);
    if (!state) return undefined;
    const rest = state.cooldowns.filter((c) => c.model !== key);
    this.patch(id, { cooldowns: [...rest, { model: key, reason, since: now, until: now + COOLDOWN_MS }] });
    return reason;
  }

  /** Re-tests each resting model with one tiny request; those that answer go back in the pool. */
  private async retestCooldowns(id: AgentId): Promise<void> {
    const now = Date.now();
    const state = this.states.get(id);
    if (!state?.cooldowns.length) return;
    const keep = state.cooldowns.filter((c) => c.until > now);
    for (const c of [...keep]) {
      const r = await this.ping(id, c.model || undefined);
      if (r.ok) keep.splice(keep.indexOf(c), 1);
    }
    // Cooldowns may have been added while the re-tests ran: keep those too.
    const added = (this.states.get(id)?.cooldowns ?? []).filter((c) => c.since > now);
    this.patch(id, { cooldowns: [...keep.filter((c) => !added.some((a) => a.model === c.model)), ...added] });
  }

  private async ping(id: AgentId, model?: string): Promise<LiveCheckResult> {
    const check = LIVE_CHECKS[id];
    try {
      const { code, stdout, stderr } = await runCli(resolveAgentBinary(AGENTS[id].binary))(
        check.args(this.states.get(id)?.models ?? [], model),
        LIVE_TIMEOUT_MS,
        getPingDir()
      );
      return check.parse(code, stdout, stderr ?? '');
    } catch (err) {
      console.error(`[Agent Pool] ${id} live check failed`, err);
      return { ok: false, message: 'The check could not run.' };
    }
  }

  private async checkOne(id: AgentId, live: boolean, scheduled: boolean): Promise<void> {
    if (this.flowRunning(id) || this.states.get(id)?.health.running) return;
    const before = this.states.get(id)!;
    const wasOk = before.health.history.at(-1)?.ok ?? USABLE.includes(before.status);
    await this.probe(id, true);
    const after = this.states.get(id)!;
    if (after.status === 'notInstalled') return;
    let ok = USABLE.includes(after.status);
    let message = after.detail ?? 'Not signed in.';
    if (ok && live) {
      const r = await this.liveCheck(id);
      ok = r.ok;
      message = r.message;
    } else {
      this.pushHealth(id, { at: Date.now(), ok, live: false });
    }
    if (scheduled && wasOk && !ok && !this.disposed) {
      void vscode.window.showWarningMessage(`Agent Pool: ${AGENTS[id].displayName} failed its health check. ${message}`);
    }
  }

  /** Sends the CLI one tiny request and records whether it answered. */
  private async liveCheck(id: AgentId): Promise<{ ok: boolean; message: string }> {
    const state = this.states.get(id)!;
    this.patch(id, { health: { ...state.health, running: true } });
    const started = Date.now();
    const result = await this.ping(id);
    const at = Date.now();
    const lastLive = { at, ok: result.ok, live: true, latencyMs: at - started, model: result.model, message: result.message };
    const health = this.states.get(id)!.health;
    this.patch(id, { health: { ...health, running: false, lastLive } });
    this.pushHealth(id, { at, ok: result.ok, live: true });
    return result;
  }

  private pushHealth(id: AgentId, entry: HealthResult): void {
    const health = this.states.get(id)?.health;
    if (health) this.patch(id, { health: { ...health, history: [...health.history, entry].slice(-HEALTH_HISTORY) } });
  }

  /** Shows on each card when the next scheduled check runs. */
  private markNext(): void {
    const nextAt = this.schedule ? Date.now() + this.schedule.minutes * 60_000 : undefined;
    for (const a of AGENT_LIST) {
      const health = this.states.get(a.id)?.health;
      if (health) this.states.set(a.id, { ...this.states.get(a.id)!, health: { ...health, nextAt } });
    }
    if (!this.disposed) this.post({ type: 'providers:state', providers: this.list() });
  }

  /* ---------- sign-in ---------- */

  public signIn(id: AgentId, methodId: unknown): void {
    const c = CONTROLLERS[id];
    const method = c.signInMethods.find((m) => m.id === methodId) ?? c.signInMethods[0];
    void this.startFlow(id, 'signIn', c.signInArgs(method.id));
  }

  public async signOut(id: AgentId): Promise<void> {
    const signOut = CONTROLLERS[id].signOut;
    if (!signOut || this.flowRunning(id)) return;
    const name = AGENTS[id].displayName;
    if (signOut.interactive) {
      // OpenCode asks which provider credential to remove, in the inline terminal.
      void this.startFlow(id, 'signOut', signOut.args);
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `Sign out of ${name}?`,
      { modal: true, detail: `This signs the ${name} CLI out everywhere it is used on this machine, not just in Agent Pool.` },
      'Sign out'
    );
    if (choice !== 'Sign out') return;
    this.patch(id, { status: 'checking' });
    const { code } = await runCli(resolveAgentBinary(AGENTS[id].binary))(signOut.args);
    if (code !== 0) void vscode.window.showErrorMessage(`Agent Pool: ${name} sign-out failed (exit ${code}).`);
    await this.probe(id);
  }

  /** Cancels a running flow, or dismisses a finished one. */
  public cancel(id: AgentId): void {
    const flow = this.flows.get(id);
    const state = this.states.get(id)?.flow;
    if (flow && state && !this.isFinished(state)) {
      flow.cancelled = true;
      this.pty.kill(flow.terminalId);
      this.patchFlow(id, { phase: 'cancelled', message: 'Sign-in was cancelled.', needsCode: false });
      this.endFlow(id);
      void this.probe(id, true);
      return;
    }
    this.endFlow(id);
    this.patch(id, { flow: undefined });
  }

  public submitCode(id: AgentId, code: string): void {
    const flow = this.flows.get(id);
    if (!flow || !this.flowRunning(id)) return;
    this.pty.write(flow.terminalId, `${code}\r`);
    this.patchFlow(id, { phase: 'verifying', needsCode: false, message: 'Code sent. Waiting for the CLI to finish.' });
  }

  public async openUrl(id: AgentId): Promise<void> {
    const flow = this.flows.get(id);
    const url = this.states.get(id)?.flow?.url;
    if (!flow || !url) return;
    const keystroke = CONTROLLERS[id].openKeystroke;
    if (keystroke && !flow.opened) {
      flow.opened = true;
      this.pty.write(flow.terminalId, keystroke);
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(url, true));
  }

  public async copy(id: AgentId, what: 'url' | 'code'): Promise<void> {
    const flow = this.states.get(id)?.flow;
    const value = what === 'url' ? flow?.url : flow?.userCode;
    if (value) {
      await vscode.env.clipboard.writeText(value);
      void vscode.window.setStatusBarMessage(`Agent Pool: ${what === 'url' ? 'sign-in link' : 'code'} copied`, 2500);
    }
  }

  public write(terminalId: string, data: string): void {
    if (this.flowForTerminal(terminalId)) this.pty.write(terminalId, data);
  }

  public resize(terminalId: string, cols: number, rows: number): void {
    if (this.flowForTerminal(terminalId)) this.pty.resize(terminalId, cols, rows);
  }

  /* ---------- flow internals ---------- */

  private async startFlow(id: AgentId, kind: SignInFlow['kind'], args: string[]): Promise<void> {
    if (this.flowRunning(id)) return;
    this.endFlow(id);
    const now = Date.now();
    const terminalId = `auth:${id}:${++this.flowCounter}`;
    const flow: ActiveFlow = {
      terminalId,
      output: '',
      startStatus: this.states.get(id)!.status,
      cancelled: false,
      opened: false,
      timers: [],
    };
    this.flows.set(id, flow);
    const name = AGENTS[id].displayName;
    this.patch(id, {
      flow: {
        kind,
        phase: 'starting',
        terminalId,
        needsCode: false,
        message: kind === 'signIn' ? `Starting ${name} sign-in…` : `Starting ${name} sign-out…`,
        startedAt: now,
        expiresAt: now + FLOW_TIMEOUT_MS,
      },
    });

    flow.timers.push(
      setTimeout(() => {
        if (this.flows.get(id) !== flow || !this.flowRunning(id)) return;
        flow.cancelled = true;
        this.pty.kill(terminalId);
        this.patchFlow(id, { phase: 'failed', needsCode: false, message: 'Sign-in expired. Start it again.' });
        this.endFlow(id);
      }, FLOW_TIMEOUT_MS)
    );
    if (kind === 'signIn' && CONTROLLERS[id].pollWhileRunning && flow.startStatus !== 'signedIn') {
      const poll = setInterval(() => void this.pollSignedIn(id, flow), POLL_MS);
      flow.timers.push(poll as unknown as NodeJS.Timeout);
    }

    try {
      await this.pty.spawn({
        id: terminalId,
        file: resolveAgentBinary(AGENTS[id].binary),
        args,
        cwd: os.homedir(),
        env: { PATH: buildAugmentedPath() },
        cols: 100,
        rows: 20,
      });
    } catch (err) {
      console.error(`[Agent Pool] ${id} sign-in could not start`, err);
      this.patchFlow(id, { phase: 'failed', message: `Could not start ${name}. Check that it runs in a terminal.` });
      this.endFlow(id);
    }
  }

  private async pollSignedIn(id: AgentId, flow: ActiveFlow): Promise<void> {
    if (this.flows.get(id) !== flow || !this.flowRunning(id)) return;
    await this.probe(id, true);
    if (this.flows.get(id) !== flow || !this.flowRunning(id)) return;
    if (this.states.get(id)?.status === 'signedIn') {
      this.succeed(id, `Signed in to ${AGENTS[id].displayName}.`);
      // Login commands exit by themselves; a TUI (agy) is closed for the user.
      setTimeout(() => this.pty.kill(flow.terminalId), 1500);
    }
  }

  private handleData(terminalId: string, data: string): void {
    const found = this.flowForTerminal(terminalId);
    if (!found) return;
    const [id, flow] = found;
    this.post({ type: 'pty:data', chatId: 'auth', id: terminalId, data });
    flow.output = (flow.output + data).slice(-MAX_SCAN);
    const state = this.states.get(id)?.flow;
    if (!state || this.isFinished(state) || state.kind !== 'signIn') return;
    const scan = scanLoginOutput(flow.output);
    const url = scan.url ?? state.url;
    const userCode = scan.userCode ?? state.userCode;
    const needsCode = state.phase === 'verifying' ? false : scan.needsCode;
    if (url === state.url && userCode === state.userCode && needsCode === state.needsCode) return;
    if (!url && !userCode && !needsCode) return;
    this.patchFlow(id, {
      phase: state.phase === 'verifying' ? 'verifying' : 'waiting',
      url,
      userCode,
      needsCode,
      message: userCode
        ? 'Open the sign-in page and confirm the code matches.'
        : needsCode
          ? 'Open the sign-in page, approve, then paste the code it shows here.'
          : 'Open the sign-in page and approve. This finishes by itself.',
    });
  }

  private async handleExit(terminalId: string, exitCode: number): Promise<void> {
    const found = this.flowForTerminal(terminalId);
    if (!found) return;
    const [id, flow] = found;
    this.post({ type: 'pty:exit', chatId: 'auth', id: terminalId, exitCode });
    const state = this.states.get(id)?.flow;
    if (flow.cancelled || !state || this.isFinished(state)) return;
    this.patchFlow(id, { phase: 'verifying', needsCode: false, message: 'Checking the sign-in…' });
    await this.probe(id, true);
    const status = this.states.get(id)?.status;
    const name = AGENTS[id].displayName;
    if (state.kind === 'signOut') {
      if (exitCode === 0) this.succeed(id, 'Done.');
      else this.fail(id, `${name} exited with code ${exitCode}.`);
    } else if (exitCode === 0 && status === 'signedIn') {
      this.succeed(id, `Signed in to ${name}.`);
    } else if (exitCode === 0 && status === 'ready') {
      this.succeed(id, 'Done.');
    } else {
      this.fail(
        id,
        exitCode === 0 ? `${name} finished, but no sign-in was found.` : `${name} exited with code ${exitCode}. See the output below.`
      );
    }
  }

  private succeed(id: AgentId, message: string): void {
    const flow = this.flows.get(id);
    this.patchFlow(id, { phase: 'succeeded', needsCode: false, message });
    this.endFlow(id, false);
    if (flow) {
      flow.timers.push(
        setTimeout(() => {
          const s = this.states.get(id)?.flow;
          if (s?.terminalId === flow.terminalId && s.phase === 'succeeded') this.patch(id, { flow: undefined });
        }, SUCCESS_LINGER_MS)
      );
    }
  }

  private fail(id: AgentId, message: string): void {
    this.patchFlow(id, { phase: 'failed', needsCode: false, message });
    this.endFlow(id, false);
  }

  /** Stops a flow's timers; `forget` also drops its PTY routing. */
  private endFlow(id: AgentId, forget = true): void {
    const flow = this.flows.get(id);
    if (!flow) return;
    for (const t of flow.timers) clearTimeout(t);
    flow.timers = [];
    if (forget) {
      const state = this.states.get(id)?.flow;
      if (state && !this.isFinished(state)) this.pty.kill(flow.terminalId);
      this.flows.delete(id);
    }
  }

  private flowRunning(id: AgentId): boolean {
    const s = this.states.get(id)?.flow;
    return Boolean(s && !this.isFinished(s));
  }

  private isFinished(flow: SignInFlow): boolean {
    return flow.phase === 'succeeded' || flow.phase === 'failed' || flow.phase === 'cancelled';
  }

  private flowForTerminal(terminalId: string): [AgentId, ActiveFlow] | undefined {
    for (const [id, flow] of this.flows) if (flow.terminalId === terminalId) return [id, flow];
    return undefined;
  }

  private patchFlow(id: AgentId, patch: Partial<SignInFlow>): void {
    const current = this.states.get(id)?.flow;
    if (current) this.patch(id, { flow: { ...current, ...patch } });
  }

  private patch(id: AgentId, patch: Partial<ProviderAuthState>): void {
    const current = this.states.get(id);
    if (!current || this.disposed) return; // a probe can finish after the panel closed
    this.states.set(id, { ...current, ...patch });
    this.post({ type: 'providers:state', providers: this.list() });
  }

  public dispose(): void {
    this.disposed = true;
    if (this.schedule) clearInterval(this.schedule.timer);
    this.schedule = undefined;
    for (const [id, flow] of this.flows) {
      for (const t of flow.timers) clearTimeout(t);
      const s = this.states.get(id)?.flow;
      if (s && !this.isFinished(s)) this.pty.kill(flow.terminalId);
    }
    this.flows.clear();
    this.pty.off('data', this.onPtyData);
    this.pty.off('exit', this.onPtyExit);
  }
}
