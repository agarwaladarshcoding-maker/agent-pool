import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import {
  AGENTS,
  type AgentDefinition,
  type AgentId,
  buildAugmentedPath,
  claudeHookSettings,
  listRecentCliSessionIds,
  resolveAgentBinary,
} from '../agents';
import { PoolServer, type SpawnRequest, type SpawnResponse } from '../pool/server';
import { writeOpencodePlugin } from '../pool/opencode-plugin';
import { PtyManager } from '../pty/pty-manager';
import {
  abbreviateTask,
  buildOrchestratorShellCommand,
  buildWorkerShellCommand,
  ExitMarkerFilter,
  formatDisplayCommand,
  resolvePosixShell,
} from '../pty/shell-command';
import { WorkerStreamAdapter } from './stream-formatter';
import { stripAnsi } from '../strip-ansi';

export type { ChatSessionEvent } from '../protocol';
import type { ChatSessionEvent, ProviderAuthState } from '../protocol';
import { buildRoster, listModels, resolveModel } from '../pool/roster';
import { skillBody } from '../pool/skill';


const BOOTSTRAP_VISIBLE_CHAR_THRESHOLD = 40;
const BOOTSTRAP_QUIET_MS = 1200;
const BOOTSTRAP_CAP_MS = 8000;
const BOOTSTRAP_SAFETY_MS = 20_000;

function countVisibleChars(data: string): number {
  const clean = stripAnsi(data).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  return clean.replace(/\s+/g, '').length;
}

/** Message appended to a cancelled worker's SpawnResponse so the orchestrator stops and summarizes. */
export function cancelNotice(reason: string): string {
  const clean = reason.trim();
  return (
    '\n[Agent Pool] The user cancelled this worker before it finished.' +
    (clean ? ` Their reason: "${clean}".` : ' They gave no reason.') +
    ' Do not re-run this task unless the user asks; tell the user what was done so far.'
  );
}

/**
 * Picks the orchestrator's CLI session id from `recentIds` (newest-first, as returned by
 * `listRecentCliSessionIds`) by ignoring `baselineIds`. When multiple new sessions exist,
 * picks the oldest one (last in `recentIds`) so it prefers the session created first.
 */
export function pickDiscoveredCliSessionId(
  recentIds: readonly string[],
  baselineIds: ReadonlySet<string>
): string | undefined {
  for (let i = recentIds.length - 1; i >= 0; i--) {
    const sid = recentIds[i];
    if (!baselineIds.has(sid)) return sid;
  }
  return undefined;
}

interface ActiveWorker {
  agent: AgentId;
  model?: string;
  output: string;
  streamAdapter: WorkerStreamAdapter;
  subagentKeys: Set<string>;
  resolve: (res: SpawnResponse) => void;
  cancelledReason?: string;
}

export class ChatSession extends EventEmitter {
  public readonly chatId: string;
  public readonly orchestratorNodeId: string;
  public readonly poolServer: PoolServer;
  public cliSessionId?: string;

  private readonly ptyManager: PtyManager;
  private readonly orchestratorId: AgentId;
  private readonly allowedWorkers: Set<AgentId>;
  private readonly cwd: string;
  private readonly initialPrompt?: string;
  private readonly isResume: boolean;
  private readonly agentRegistry: Record<AgentId, AgentDefinition>;
  private readonly providers: () => ProviderAuthState[];
  private readonly onWorkerExit?: (agent: AgentId, model: string | undefined, exitCode: number, output: string) => string | undefined;
  private readonly listCliSessionIds: (agentId: AgentId, cwd: string) => Promise<string[]>;

  private readonly extraDirs: string[];
  private readonly autoEdit: boolean;
  /** Subagents the orchestrator CLI started itself, by the CLI's own agent id -> map node id. */
  private readonly nativeAgents = new Map<string, string>();
  /** Task descriptions seen just before a native subagent starts, oldest first. */
  private readonly pendingNativeTasks: string[] = [];
  private nativeCounter = 0;

  private readonly activeWorkers = new Map<string, ActiveWorker>();
  private readonly nodePositions = new Map<string, { x: number; y: number }>();
  private baselineCliSessionIds = new Set<string>();
  private workerCounter = 0;
  private activeWorkerSlots = 0;
  private orchestratorStarted = false;
  private bootstrapSent = false;
  private initialPromptSent = false;
  private bootstrapTimer: NodeJS.Timeout | null = null;
  private bootstrapSafetyTimer: NodeJS.Timeout | null = null;
  private bootstrapCapTimer: NodeJS.Timeout | null = null;
  private initialPromptTimer: NodeJS.Timeout | null = null;
  private sendLineTimer: NodeJS.Timeout | null = null;
  private discoverTimer: NodeJS.Timeout | null = null;
  private discoverAttempts = 0;
  private discoveryStopped = false;
  private discoveryInFlight: Promise<void> | null = null;
  private freezeDiscoveryPromise: Promise<void> | null = null;
  private orchOutputBuf = '';
  private orchVisibleChars = 0;
  private bootstrapThresholdReached = false;
  private readonly orchMarkerFilter = new ExitMarkerFilter();
  private orchestratorState: 'starting' | 'running' | 'idle' = 'starting';
  private orchestratorRunCount = 0;
  private disposed = false;

  constructor(opts: {
    chatId?: string;
    ptyManager: PtyManager;
    orchestratorId: AgentId;
    allowedWorkers: AgentId[];
    cwd: string;
    /** Other workspace folders the orchestrator may use. */
    extraDirs?: string[];
    /** Edit files in the workspace without asking (outside it the CLI still asks). */
    autoEdit?: boolean;
    initialPrompt?: string;
    cliSessionId?: string;
    isResume?: boolean;
    agentRegistry?: Record<AgentId, AgentDefinition>;
    /** The latest provider checks, for the model pool. */
    providers?: () => ProviderAuthState[];
    /** Told when a worker exits; returns a reason if its model hit a limit and now rests. */
    onWorkerExit?: (agent: AgentId, model: string | undefined, exitCode: number, output: string) => string | undefined;
    /** Override for listing CLI session ids (tests). */
    listCliSessionIds?: (agentId: AgentId, cwd: string) => Promise<string[]>;
  }) {
    super();
    this.chatId = opts.chatId ?? 'chat-1';
    this.orchestratorNodeId = `${this.chatId}:orchestrator`;
    this.ptyManager = opts.ptyManager;
    this.orchestratorId = opts.orchestratorId;
    this.allowedWorkers = new Set(opts.allowedWorkers);
    this.cwd = opts.cwd;
    this.extraDirs = (opts.extraDirs ?? []).filter((d) => d && d !== opts.cwd);
    this.autoEdit = opts.autoEdit ?? false;
    this.initialPrompt = opts.initialPrompt?.trim() || undefined;
    this.isResume = Boolean(opts.isResume && opts.cliSessionId);
    this.agentRegistry = opts.agentRegistry ?? AGENTS;
    this.providers = opts.providers ?? (() => []);
    this.onWorkerExit = opts.onWorkerExit;
    this.listCliSessionIds = opts.listCliSessionIds ?? listRecentCliSessionIds;

    const orch = this.agentRegistry[this.orchestratorId];
    if (opts.cliSessionId) {
      this.cliSessionId = opts.cliSessionId;
    } else if (orch?.supportsExplicitSessionId) {
      this.cliSessionId = crypto.randomUUID();
    }

    this.poolServer = new PoolServer((req) => this.handleSpawnRequest(req), {
      models: (agent, filter) => {
        if (!agent) return this.pool();
        return this.allowedWorkers.has(agent as AgentId)
          ? listModels(agent as AgentId, this.provider(agent as AgentId), filter)
          : `Agent "${agent}" is not allowed in this session.`;
      },
      skill: () => `${skillBody()}\n\n## The pool now\n\n${this.pool()}`,
      hook: (payload, parentId) => this.handleHook(payload, parentId),
    });

    this.ptyManager.on('data', this.onPtyData);
    this.ptyManager.on('process', this.onPtyProcess);
    this.ptyManager.on('exit', this.onPtyExit);
  }

  public getBootstrapMessage(): string {
    const allowedList =
      this.allowedWorkers.size > 0
        ? Array.from(this.allowedWorkers)
            .map((id) => `${id} (${this.agentRegistry[id]?.displayName ?? id})`)
            .join(', ')
        : 'none';

    return (
      this.folderNote() +
      `You can delegate a task by running \`pool spawn <agent> "<task>"\` in the shell. ` +
      `ONLY the following agents are allowed in this session: ${allowedList}. ` +
      `The command blocks until the worker finishes and prints the result to stdout. ` +
      `STRICT RULE: If the user asks you to spawn or delegate to an agent that is NOT in that allowed list, ` +
      `do NOT substitute or fall back to another allowed agent and do NOT answer on that agent's behalf — ` +
      `instead, clearly tell the user that the requested agent is not allowed in this session (and list which agents are allowed, if any).` +
      (this.allowedWorkers.size
        ? ` Before your first pool spawn, follow your pool-dispatch skill (if you don't have it, run \`pool skill\`) and run \`pool models\` for the live model pool.`
        : '')
    );
  }

  /** Tells the orchestrator which folders it works in, and where the code map is, if there is one. */
  private folderNote(): string {
    const dirs = [this.cwd, ...this.extraDirs];
    const map = dirs
      .map((d) => path.join(d, 'codemap', 'AGENTS.md'))
      .find((f) => {
        try {
          return fs.statSync(f).isFile();
        } catch {
          return false;
        }
      });
    return (
      `Your workspace is ${dirs.map((d) => `"${d}"`).join(', ')}: work there directly. ` +
      `For any folder outside it, ask the user before reading or changing it. ` +
      (map ? `To understand this codebase fast, read "${map}" first (an index of every file, symbol and doc), and point subagents to it. ` : '')
    );
  }

  /** The live model pool for this session's workers, one line per agent. */
  private pool(): string {
    const roster = buildRoster([...this.allowedWorkers], this.providers());
    return roster
      ? roster.split(/ (?=- )/).join('\n')
      : 'No model information yet. Spawn a plain `<agent>` to use its default model.';
  }

  private provider(id: AgentId): ProviderAuthState | undefined {
    return this.providers().find((p) => p.id === id);
  }

  public start(): void {
    const orch = this.agentRegistry[this.orchestratorId];
    if (!orch) return;

    if (this.cliSessionId) {
      this.emit('ui', {
        type: 'session:cliId',
        chatId: this.chatId,
        cliSessionId: this.cliSessionId,
      } satisfies ChatSessionEvent);
    }

    const pos = { x: 40, y: 40 };
    this.nodePositions.set(this.orchestratorNodeId, pos);
    this.emit('ui', {
      type: 'node:add',
      chatId: this.chatId,
      node: {
        id: this.orchestratorNodeId,
        title: orch.displayName,
        role: 'orchestrator',
        x: pos.x,
        y: pos.y,
        startedAt: Date.now(),
        agentId: this.orchestratorId,
      },
    } satisfies ChatSessionEvent);
  }

  public async onNodeReady(id: string, cols: number, rows: number): Promise<void> {
    if (id !== this.orchestratorNodeId || this.orchestratorStarted) return;
    this.orchestratorStarted = true;

    const orch = this.agentRegistry[this.orchestratorId];
    if (!orch) return;

    if (!this.cliSessionId && !orch.supportsExplicitSessionId) {
      const existing = await this.listCliSessionIds(this.orchestratorId, this.cwd);
      this.baselineCliSessionIds = new Set(existing);
    }
    if (this.disposed) return;

    const bootstrap = this.getBootstrapMessage();
    const hookCommand = `"${path.join(this.poolServer.tempDir, 'pool')}" hook`;

    let promptFile: string | undefined;
    let settingsFile: string | undefined;
    if (orch.id === 'claude') {
      if (orch.supportsSystemPromptFlag) {
        promptFile = path.join(this.poolServer.tempDir, 'claude-system-prompt.txt');
        fs.writeFileSync(promptFile, bootstrap, { mode: 0o600 });
      }
      settingsFile = path.join(this.poolServer.tempDir, 'claude-settings.json');
      fs.writeFileSync(settingsFile, claudeHookSettings(hookCommand), { mode: 0o600 });
    }

    const args = orch.interactiveArgs({
      bootstrapPrompt: orch.supportsSystemPromptFlag ? bootstrap : undefined,
      bootstrapPromptFile: promptFile,
      sessionId: !this.isResume ? this.cliSessionId : undefined,
      resumeSessionId: this.isResume ? this.cliSessionId : undefined,
      addDirs: this.extraDirs,
      autoEdit: this.autoEdit,
      hookCommand,
      settingsFile,
    });
    const bin = resolveAgentBinary(orch.binary);
    const env: Record<string, string> = {
      PATH: buildAugmentedPath([this.poolServer.tempDir]),
      POOL_SOCKET: this.poolServer.socketPath,
      POOL_NODE_ID: this.orchestratorNodeId,
    };
    if (orch.id === 'opencode') {
      writeOpencodePlugin(this.poolServer.tempDir);
      env.OPENCODE_CONFIG_DIR = path.join(this.poolServer.tempDir, 'opencode');
    }

    if (process.platform === 'win32') {
      await this.ptyManager.spawn({
        id: this.orchestratorNodeId,
        file: bin,
        args,
        cwd: this.cwd,
        env,
        cols: cols || 76,
        rows: rows || 18,
      });

      if (!orch.supportsSystemPromptFlag && !this.bootstrapSent) {
        this.scheduleBootstrap(2800);
      }
    } else {
      const visibleArgs = orch.interactiveArgs({
        sessionId: !this.isResume ? this.cliSessionId : undefined,
        resumeSessionId: this.isResume ? this.cliSessionId : undefined,
        addDirs: this.extraDirs,
        autoEdit: this.autoEdit,
      });
      const launch = buildOrchestratorShellCommand({
        shell: resolvePosixShell(),
        bin,
        args,
        displayBin: orch.binary,
        displayArgs: visibleArgs,
        poolDir: this.poolServer.tempDir,
      });

      await this.ptyManager.spawn({
        id: this.orchestratorNodeId,
        file: launch.file,
        args: launch.args,
        cwd: this.cwd,
        env,
        cols: cols || 76,
        rows: rows || 18,
      });
    }

    if (this.disposed) {
      this.ptyManager.kill(this.orchestratorNodeId);
      return;
    }

    if (!this.cliSessionId && !orch.supportsExplicitSessionId) {
      this.scheduleCliSessionDiscovery(6000);
    }
  }

  public writeToNode(id: string, data: string): void {
    this.ptyManager.write(id, data);
  }

  public resizeNode(id: string, cols: number, rows: number): void {
    this.ptyManager.resize(id, cols, rows);
  }

  /** Marks an active worker as cancelled by the user and terminates its PTY. */
  public cancelWorker(id: string, reason: string): boolean {
    if (this.disposed) return false;
    const worker = this.activeWorkers.get(id);
    if (!worker) return false;
    const clean = reason.trim();
    if (worker.cancelledReason === undefined) {
      worker.cancelledReason = clean;
      const note = clean ? `[cancelled by user: ${clean}]` : '[cancelled by user]';
      this.emit('ui', {
        type: 'pty:data',
        chatId: this.chatId,
        id,
        data: `\r\n\x1b[90m${note}\x1b[0m\r\n`,
      } satisfies ChatSessionEvent);
    }
    this.ptyManager.kill(id);
    return true;
  }

  private discoverCliSessionOnce(): Promise<void> {
    if (this.discoveryInFlight) return this.discoveryInFlight;
    this.discoveryInFlight = (async () => {
      try {
        if (this.disposed || this.cliSessionId) return;
        const latest = await this.listCliSessionIds(this.orchestratorId, this.cwd);
        if (this.disposed || this.cliSessionId) return;
        const created = pickDiscoveredCliSessionId(latest, this.baselineCliSessionIds);
        if (created) {
          this.cliSessionId = created;
          this.emit('ui', {
            type: 'session:cliId',
            chatId: this.chatId,
            cliSessionId: created,
          } satisfies ChatSessionEvent);
        }
      } finally {
        this.discoveryInFlight = null;
      }
    })();
    return this.discoveryInFlight;
  }

  /**
   * Resolves or stops CLI session discovery before the first worker spawns so discovery can
   * never later adopt a worker's CLI session in the same folder.
   */
  private freezeCliSessionDiscovery(): Promise<void> {
    if (!this.freezeDiscoveryPromise) {
      this.discoveryStopped = true;
      if (this.discoverTimer) {
        clearTimeout(this.discoverTimer);
        this.discoverTimer = null;
      }
      const orch = this.agentRegistry[this.orchestratorId];
      this.freezeDiscoveryPromise =
        this.orchestratorStarted && !this.cliSessionId && orch && !orch.supportsExplicitSessionId
          ? this.discoverCliSessionOnce()
          : Promise.resolve();
    }
    return this.freezeDiscoveryPromise;
  }

  private scheduleCliSessionDiscovery(delayMs: number): void {
    if (this.disposed || this.cliSessionId || this.discoveryStopped) return;
    if (this.discoverTimer) {
      clearTimeout(this.discoverTimer);
    }
    this.discoverTimer = setTimeout(async () => {
      this.discoverTimer = null;
      if (this.disposed || this.cliSessionId || this.discoveryStopped) return;
      await this.discoverCliSessionOnce();
      if (!this.disposed && !this.cliSessionId && !this.discoveryStopped && ++this.discoverAttempts < 15) {
        // Give up after about two minutes: the session then simply can't be resumed by id.
        this.scheduleCliSessionDiscovery(8000);
      }
    }, delayMs);
  }

  private clearBootstrapTimers(): void {
    if (this.bootstrapTimer) {
      clearTimeout(this.bootstrapTimer);
      this.bootstrapTimer = null;
    }
    if (this.bootstrapSafetyTimer) {
      clearTimeout(this.bootstrapSafetyTimer);
      this.bootstrapSafetyTimer = null;
    }
    if (this.bootstrapCapTimer) {
      clearTimeout(this.bootstrapCapTimer);
      this.bootstrapCapTimer = null;
    }
  }

  private clearInitialTimers(): void {
    this.clearBootstrapTimers();
    if (this.initialPromptTimer) {
      clearTimeout(this.initialPromptTimer);
      this.initialPromptTimer = null;
    }
    if (this.sendLineTimer) {
      clearTimeout(this.sendLineTimer);
      this.sendLineTimer = null;
    }
  }

  private isCliForeground(): boolean {
    return process.platform === 'win32' || this.orchestratorState === 'running';
  }

  private sendLine(text: string): void {
    if (this.disposed || !this.isCliForeground()) return;
    this.ptyManager.write(this.orchestratorNodeId, text);
    if (this.sendLineTimer) {
      clearTimeout(this.sendLineTimer);
    }
    this.sendLineTimer = setTimeout(() => {
      this.sendLineTimer = null;
      if (!this.disposed && this.isCliForeground()) {
        this.ptyManager.write(this.orchestratorNodeId, '\r');
      }
    }, 120);
  }

  private sendBootstrap(): void {
    this.clearBootstrapTimers();
    if (this.bootstrapSent || this.disposed || !this.isCliForeground()) return;
    this.bootstrapSent = true;
    const bootstrap = this.getBootstrapMessage();
    const text = this.initialPrompt
      ? `${bootstrap} — Now handle this user request: ${this.initialPrompt}`
      : bootstrap;
    this.initialPromptSent = Boolean(this.initialPrompt);
    this.sendLine(text);
  }

  private scheduleBootstrap(delayMs: number): void {
    if (this.bootstrapSent || this.disposed || !this.isCliForeground()) return;
    if (this.bootstrapTimer) {
      clearTimeout(this.bootstrapTimer);
    }
    this.bootstrapTimer = setTimeout(() => {
      this.bootstrapTimer = null;
      this.sendBootstrap();
    }, delayMs);
  }

  private maybeSendSystemPromptInitialTurn(): void {
    if (!this.initialPrompt || this.initialPromptSent || this.disposed || !this.isCliForeground()) return;
    const clean = stripAnsi(this.orchOutputBuf);
    // The main screen's banner ("Claude Code v2.1.337"; older builds: "shortcuts", "Welcome").
    const ready = /Claude\s*Code\s*v?\d/.test(clean) || clean.includes('shortcuts') || clean.includes('Welcome');
    if (/trust\s*this\s*folder/i.test(clean) && !ready) {
      return;
    }
    if (ready) {
      this.initialPromptSent = true;
      const promptText = this.initialPrompt;
      this.initialPromptTimer = setTimeout(() => {
        this.initialPromptTimer = null;
        this.sendLine(promptText);
      }, 900);
    }
  }

  private addNativeNode(opts: {
    key: string;
    title: string;
    task: string;
    parentId: string;
    ownerName: string;
    kind: string;
    /** The CLI that started this subagent; defaults to the orchestrator. */
    ownerAgent?: AgentId;
  }): boolean {
    if (this.nativeAgents.has(opts.key)) return false;
    const nodeId = `${this.chatId}:native-${++this.nativeCounter}`;
    this.nativeAgents.set(opts.key, nodeId);

    const parent = this.nodePositions.has(opts.parentId) ? opts.parentId : this.orchestratorNodeId;
    const parentPos = this.nodePositions.get(parent) ?? { x: 40, y: 40 };
    const slot = this.activeWorkerSlots++;
    const pos = { x: parentPos.x + 620, y: parentPos.y + slot * 370 };
    this.nodePositions.set(nodeId, pos);

    this.emit('ui', {
      type: 'node:add',
      chatId: this.chatId,
      node: {
        id: nodeId,
        title: opts.title,
        role: 'worker',
        x: pos.x,
        y: pos.y,
        parentId: parent,
        startedAt: Date.now(),
        task: opts.task,
        native: true,
        agentId: opts.ownerAgent ?? this.orchestratorId,
      },
    } satisfies ChatSessionEvent);

    const terminalOwner =
      parent === this.orchestratorNodeId || !this.activeWorkers.has(parent)
        ? "the orchestrator's terminal"
        : `${opts.ownerName}'s terminal`;

    this.emit('ui', {
      type: 'pty:data',
      chatId: this.chatId,
      id: nodeId,
      data: `\x1b[36m${opts.ownerName} started its own ${opts.kind} subagent.\x1b[0m\r\n${opts.task.replace(/\n/g, '\r\n')}\r\n\r\n\x1b[2mIt runs inside ${opts.ownerName}; its progress shows in ${terminalOwner}.\x1b[0m\r\n`,
    } satisfies ChatSessionEvent);

    return true;
  }

  private removeNativeNode(key: string): void {
    const nodeId = this.nativeAgents.get(key);
    if (!nodeId) return;
    this.nativeAgents.delete(key);
    this.activeWorkerSlots = Math.max(0, this.activeWorkerSlots - 1);
    this.nodePositions.delete(nodeId);
    this.emit('ui', { type: 'node:remove', chatId: this.chatId, id: nodeId } satisfies ChatSessionEvent);
  }

  /**
   * Hook events from the orchestrator CLI (Claude Code, Antigravity, OpenCode) that report its
   * own subagents so they appear as native child cards on the map and canvas.
   */
  private handleHook(payload: unknown, parentId: string): void {
    if (this.disposed || !payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const p = payload as Record<string, unknown>;
    const orch = this.agentRegistry[this.orchestratorId]?.displayName ?? 'Orchestrator';

    if (p.source === 'opencode' || p.hookEventName === 'OpenCodeTaskStart' || p.hookEventName === 'OpenCodeTaskEnd') {
      this.handleOpencodeHook(p, parentId, orch);
      return;
    }

    if (typeof p.hookEventName === 'string' && ('toolCall' in p || typeof p.conversationId === 'string')) {
      this.handleAgyHook(p, parentId, orch);
      return;
    }

    this.handleClaudeHook(p, parentId, orch);
  }

  private handleOpencodeHook(p: Record<string, unknown>, parentId: string, orch: string): void {
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const event = str(p.hookEventName);
    const callId = str(p.callID);
    if (!callId) return;
    const key = `oc:${callId}`;

    if (event === 'OpenCodeTaskStart') {
      const subagentType = str(p.subagentType).trim() || 'task';
      const desc = str(p.description).trim();
      const promptText = str(p.prompt).trim();
      const task =
        desc && promptText
          ? desc === promptText
            ? desc
            : `${desc}\n${promptText}`
          : desc || promptText || subagentType;
      this.addNativeNode({
        key,
        title: `${orch} subagent · ${subagentType}`,
        task,
        parentId,
        ownerName: orch,
        kind: subagentType,
      });
      return;
    }

    if (event === 'OpenCodeTaskEnd') {
      this.removeNativeNode(key);
    }
  }

  private handleAgyHook(p: Record<string, unknown>, parentId: string, orch: string): void {
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const event = str(p.hookEventName);

    if (event === 'PostToolUse') {
      const toolCall = p.toolCall && typeof p.toolCall === 'object' ? (p.toolCall as Record<string, unknown>) : null;
      if (!toolCall || str(toolCall.name) !== 'invoke_subagent') return;
      const err = p.error;
      const hasError = typeof err === 'string' ? err.trim().length > 0 : Boolean(err);
      if (hasError) return;

      const match = /"conversationId"\s*:\s*"([0-9a-f-]{36})"/i.exec(str(p.result));
      if (!match) return;
      const childConvId = match[1];

      const args = toolCall.args && typeof toolCall.args === 'object' ? (toolCall.args as Record<string, unknown>) : {};
      const roleOrType = str(args.Role).trim() || str(args.TypeName).trim() || 'subagent';
      const task = str(args.Prompt) || roleOrType;

      const callerConvId = str(p.conversationId);
      const callerNodeId = callerConvId ? this.nativeAgents.get(callerConvId) : undefined;
      const resolvedParent = callerNodeId && this.nodePositions.has(callerNodeId) ? callerNodeId : parentId;

      this.addNativeNode({
        key: childConvId,
        title: `${orch} subagent · ${roleOrType}`,
        task,
        parentId: resolvedParent,
        ownerName: orch,
        kind: roleOrType,
      });
      return;
    }

    if (event === 'Stop') {
      const convId = str(p.conversationId);
      const rootId = str(p.rootConversationId);
      if (p.fullyIdle === true && convId && convId !== rootId && this.nativeAgents.has(convId)) {
        this.removeNativeNode(convId);
      }
    }
  }

  private handleClaudeHook(p: Record<string, unknown>, parentId: string, orch: string): void {
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const event = str(p.hook_event_name);

    if (event === 'PreToolUse') {
      const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
      const task = str(input.description) || str(input.prompt);
      if (task) this.pendingNativeTasks.push(task.slice(0, 500));
      if (this.pendingNativeTasks.length > 20) this.pendingNativeTasks.shift();
      return;
    }

    if (event === 'SubagentStart') {
      const agentId = str(p.agent_id);
      if (!agentId) return;
      const type = str(p.agent_type) || 'subagent';
      const task = this.pendingNativeTasks.shift() ?? type;
      this.addNativeNode({
        key: agentId,
        title: `${orch} subagent · ${type}`,
        task,
        parentId,
        ownerName: orch,
        kind: type,
      });
      return;
    }

    if (event === 'SubagentStop') {
      const agentId = str(p.agent_id);
      if (agentId) this.removeNativeNode(agentId);
    }
  }

  private handleWorkerSubagents(workerId: string, worker: ActiveWorker): void {
    const events = worker.streamAdapter.drainSubagentEvents();
    if (events.length === 0) return;
    const ownerName = this.agentRegistry[worker.agent]?.displayName ?? worker.agent;
    for (const ev of events) {
      const key = `${workerId}:${ev.id}`;
      if (ev.type === 'start') {
        if (
          this.addNativeNode({
            key,
            title: `${ownerName} subagent · ${ev.subagentType}`,
            task: ev.task,
            parentId: workerId,
            ownerName,
            kind: ev.subagentType,
            ownerAgent: worker.agent,
          })
        ) {
          worker.subagentKeys.add(key);
        }
      } else {
        worker.subagentKeys.delete(key);
        this.removeNativeNode(key);
      }
    }
  }

  private clearWorkerSubagents(worker: ActiveWorker): void {
    for (const key of [...worker.subagentKeys]) {
      this.removeNativeNode(key);
    }
    worker.subagentKeys.clear();
  }

  private async handleSpawnRequest(req: SpawnRequest): Promise<SpawnResponse> {
    // "agent:model" picks a model; agent ids never contain a colon, model ids may (":free").
    const colon = req.agent.indexOf(':');
    const agentId = (colon === -1 ? req.agent : req.agent.slice(0, colon)) as AgentId;
    const requestedModel = colon === -1 ? undefined : req.agent.slice(colon + 1).trim() || undefined;
    if (!this.allowedWorkers.has(agentId)) {
      const allowed = Array.from(this.allowedWorkers).join(', ') || 'none';
      return {
        ok: false,
        error:
          `Agent "${req.agent}" is NOT allowed in this session (allowed agents: ${allowed}). ` +
          `Do NOT substitute or fall back to another agent; inform the user that "${req.agent}" is not allowed.`,
      };
    }

    const agentDef = this.agentRegistry[agentId];
    if (!agentDef) {
      return { ok: false, error: `Unknown agent "${req.agent}".` };
    }

    // A CLI that is not installed or signed out would only fail after starting: say so now.
    const status = this.provider(agentId)?.status;
    if (status === 'notInstalled' || status === 'signedOut') {
      return {
        ok: false,
        error: `${agentDef.displayName} is ${status === 'signedOut' ? 'signed out' : 'not installed'}. Pick another allowed agent or ask the user to fix it in Settings → Providers.`,
      };
    }
    let model: string | undefined;
    if (requestedModel) {
      const r = resolveModel(agentId, this.provider(agentId), requestedModel);
      if (!r.ok) return { ok: false, error: r.error };
      model = r.ref;
    }
    const oneShotArgs = agentDef.oneShotArgs(req.task, model);
    if (!oneShotArgs) {
      return {
        ok: false,
        error: `Agent "${req.agent}" is orchestrator-only and has no one-shot mode.`,
      };
    }

    if (this.freezeDiscoveryPromise) {
      await this.freezeDiscoveryPromise;
    } else if (!this.discoveryStopped) {
      const orch = this.agentRegistry[this.orchestratorId];
      if (this.orchestratorStarted && !this.cliSessionId && orch && !orch.supportsExplicitSessionId) {
        await this.freezeCliSessionDiscovery();
      } else {
        this.discoveryStopped = true;
      }
    }
    if (this.disposed) {
      return { ok: false, error: 'Session disposed before worker started.' };
    }

    const workerId = `${this.chatId}:worker-${++this.workerCounter}`;
    const parentPos = this.nodePositions.get(req.parentId) ?? { x: 40, y: 40 };
    const slot = this.activeWorkerSlots++;
    const workerPos = {
      x: parentPos.x + 620,
      y: parentPos.y + slot * 370,
    };
    this.nodePositions.set(workerId, workerPos);

    this.emit('ui', {
      type: 'node:add',
      chatId: this.chatId,
      node: {
        id: workerId,
        title: model ? `${agentDef.displayName} · ${model}` : agentDef.displayName,
        role: 'worker',
        x: workerPos.x,
        y: workerPos.y,
        parentId: req.parentId,
        startedAt: Date.now(),
        task: req.task,
        agentId,
      },
    } satisfies ChatSessionEvent);

    const shortTask = abbreviateTask(req.task);
    const displayArgs = agentDef.oneShotArgs(shortTask, model) ?? oneShotArgs;
    const visibleCmd = `$ ${formatDisplayCommand(agentDef.binary, displayArgs)}`;
    this.emit('ui', {
      type: 'pty:data',
      chatId: this.chatId,
      id: workerId,
      data: `\x1b[90m${visibleCmd}\x1b[0m\r\n`,
    } satisfies ChatSessionEvent);

    return new Promise<SpawnResponse>((resolve) => {
      const streamAdapter = new WorkerStreamAdapter(agentDef.oneShotFormat);
      this.activeWorkers.set(workerId, {
        agent: agentId,
        model,
        output: '',
        streamAdapter,
        subagentKeys: new Set(),
        resolve,
      });

      const bin = resolveAgentBinary(agentDef.binary);
      const spawnOpts =
        process.platform === 'win32'
          ? { file: bin, args: oneShotArgs }
          : buildWorkerShellCommand({
              shell: resolvePosixShell(),
              bin,
              args: oneShotArgs,
            });
      this.ptyManager
        .spawn({
          id: workerId,
          file: spawnOpts.file,
          args: spawnOpts.args,
          cwd: this.cwd,
          env: {
            PATH: buildAugmentedPath(),
          },
          omitEnv: ['POOL_SOCKET', 'POOL_NODE_ID'],
          cols: 76,
          rows: 18,
        })
        .catch((err) => {
          this.activeWorkers.delete(workerId);
          this.activeWorkerSlots = Math.max(0, this.activeWorkerSlots - 1);
          this.nodePositions.delete(workerId);
          this.emit('ui', {
            type: 'node:remove',
            chatId: this.chatId,
            id: workerId,
          } satisfies ChatSessionEvent);
          resolve({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    });
  }

  private readyForBootstrap(): boolean {
    const orch = this.agentRegistry[this.orchestratorId];
    if (!orch || !this.isCliForeground()) return false;
    if (process.platform !== 'win32' && this.orchestratorRunCount !== 1) return false;
    if (orch.supportsSystemPromptFlag) {
      if (this.initialPrompt && !this.initialPromptSent) {
        this.maybeSendSystemPromptInitialTurn();
      }
      return false;
    }
    return !this.bootstrapSent;
  }

  private triggerInitialInput(bootstrapDelayMs: number): void {
    if (this.readyForBootstrap()) {
      this.scheduleBootstrap(bootstrapDelayMs);
    }
  }

  private onOrchestratorForeground(): void {
    if (!this.readyForBootstrap()) return;

    this.orchVisibleChars = 0;
    this.bootstrapThresholdReached = false;
    this.clearBootstrapTimers();
    this.bootstrapSafetyTimer = setTimeout(() => {
      this.bootstrapSafetyTimer = null;
      this.sendBootstrap();
    }, BOOTSTRAP_SAFETY_MS);
  }

  private onOrchestratorData(data: string): void {
    if (!this.readyForBootstrap()) return;

    this.orchVisibleChars += countVisibleChars(data);
    if (this.orchVisibleChars < BOOTSTRAP_VISIBLE_CHAR_THRESHOLD) return;

    if (!this.bootstrapThresholdReached) {
      this.bootstrapThresholdReached = true;
      if (this.bootstrapSafetyTimer) {
        clearTimeout(this.bootstrapSafetyTimer);
        this.bootstrapSafetyTimer = null;
      }
      this.bootstrapCapTimer = setTimeout(() => {
        this.bootstrapCapTimer = null;
        this.sendBootstrap();
      }, BOOTSTRAP_CAP_MS);
    }

    this.scheduleBootstrap(BOOTSTRAP_QUIET_MS);
  }

  private onPtyProcess = (id: string, name: string): void => {
    if (this.disposed || !this.orchestratorStarted || id !== this.orchestratorNodeId) return;
    const orch = this.agentRegistry[this.orchestratorId];
    if (!orch) return;

    const baseName = path.posix.basename(name);
    const isAgentRunning = orch.processPattern.test(name) || orch.processPattern.test(baseName);

    if (isAgentRunning) {
      if (this.orchestratorState !== 'running') {
        this.orchestratorState = 'running';
        this.orchestratorRunCount += 1;
        this.emit('ui', {
          type: 'node:state',
          chatId: this.chatId,
          id: this.orchestratorNodeId,
          running: true,
          at: Date.now(),
        } satisfies ChatSessionEvent);
        if (process.platform === 'win32') {
          this.triggerInitialInput(2800);
        } else {
          this.onOrchestratorForeground();
        }
      }
    } else if (this.orchestratorState === 'running') {
      this.orchestratorState = 'idle';
      this.clearInitialTimers();
      this.emit('ui', {
        type: 'node:state',
        chatId: this.chatId,
        id: this.orchestratorNodeId,
        running: false,
        at: Date.now(),
      } satisfies ChatSessionEvent);
    }
  };

  private onPtyData = (id: string, data: string): void => {
    if (this.disposed || !id.startsWith(`${this.chatId}:`)) return;

    if (id === this.orchestratorNodeId) {
      const { text, exitCodes } = this.orchMarkerFilter.feed(data);
      data = text;

      const exitEvents: ChatSessionEvent[] = [];
      for (const exitCode of exitCodes) {
        if (this.orchestratorState === 'running' || this.orchestratorState === 'starting') {
          this.orchestratorState = 'idle';
          this.clearInitialTimers();
          exitEvents.push({
            type: 'node:state',
            chatId: this.chatId,
            id: this.orchestratorNodeId,
            running: false,
            at: Date.now(),
            exitCode,
          });
        }
      }

      if (data) {
        // Only read until the first prompt goes in; kept short so a long session can't grow it.
        if (!this.bootstrapSent || !this.initialPromptSent) this.orchOutputBuf = (this.orchOutputBuf + data).slice(-64 * 1024);
        else this.orchOutputBuf = '';
        if (process.platform === 'win32') {
          this.triggerInitialInput(1200);
        } else {
          this.onOrchestratorData(data);
        }
        this.emit('ui', {
          type: 'pty:data',
          chatId: this.chatId,
          id,
          data,
        } satisfies ChatSessionEvent);
      }

      for (const ev of exitEvents) {
        this.emit('ui', ev);
      }
      return;
    }

    const worker = this.activeWorkers.get(id);
    if (worker) {
      // The raw stream is only a fallback answer: keep its tail, so a chatty worker can't grow it without bound.
      worker.output = (worker.output + data).slice(-2 * 1024 * 1024);
      const formatted = worker.streamAdapter.feed(data);
      if (formatted) {
        this.emit('ui', {
          type: 'pty:data',
          chatId: this.chatId,
          id,
          data: formatted,
        } satisfies ChatSessionEvent);
      }
      this.handleWorkerSubagents(id, worker);
      return;
    }

    this.emit('ui', {
      type: 'pty:data',
      chatId: this.chatId,
      id,
      data,
    } satisfies ChatSessionEvent);
  };

  private onPtyExit = (id: string, exitCode: number): void => {
    if (this.disposed || !id.startsWith(`${this.chatId}:`)) return;

    const worker = this.activeWorkers.get(id);
    if (worker) {
      const tail = worker.streamAdapter.flush();
      if (tail) {
        this.emit('ui', {
          type: 'pty:data',
          chatId: this.chatId,
          id,
          data: tail,
        } satisfies ChatSessionEvent);
      }
      this.handleWorkerSubagents(id, worker);
      this.clearWorkerSubagents(worker);
      this.activeWorkers.delete(id);
      this.activeWorkerSlots = Math.max(0, this.activeWorkerSlots - 1);
      this.nodePositions.delete(id);
      this.emit('ui', {
        type: 'node:remove',
        chatId: this.chatId,
        id,
      } satisfies ChatSessionEvent);
      let output = worker.streamAdapter.getFinalOutput(worker.output);
      if (worker.cancelledReason !== undefined) {
        output += cancelNotice(worker.cancelledReason);
      } else {
        const limit = this.onWorkerExit?.(worker.agent, worker.model, exitCode, stripAnsi(output));
        if (limit) {
          // Save the orchestrator a lookup: say what happened and what is usable now.
          const name = worker.model ? `${worker.agent}:${worker.model}` : worker.agent;
          output += `\n[Agent Pool] ${name} hit a ${limit} and is resting. Usable now:\n${this.pool()}`;
        }
      }
      worker.resolve({ ok: true, output, exitCode });
      return;
    }

    if (id === this.orchestratorNodeId) {
      const tail = this.orchMarkerFilter.flush();
      if (tail) {
        this.emit('ui', {
          type: 'pty:data',
          chatId: this.chatId,
          id,
          data: tail,
        } satisfies ChatSessionEvent);
      }
      this.clearInitialTimers();
    }

    this.emit('ui', {
      type: 'pty:exit',
      chatId: this.chatId,
      id,
      exitCode,
    } satisfies ChatSessionEvent);
  };

  public dispose(): void {
    this.disposed = true;
    this.clearInitialTimers();
    if (this.discoverTimer) {
      clearTimeout(this.discoverTimer);
      this.discoverTimer = null;
    }
    this.ptyManager.off('data', this.onPtyData);
    this.ptyManager.off('process', this.onPtyProcess);
    this.ptyManager.off('exit', this.onPtyExit);
    if (this.orchestratorStarted) {
      this.ptyManager.kill(this.orchestratorNodeId);
    }
    for (const [id, worker] of this.activeWorkers.entries()) {
      this.ptyManager.kill(id);
      worker.resolve({ ok: false, error: 'Session disposed before worker completed.' });
    }
    this.activeWorkers.clear();
    this.nativeAgents.clear();
    this.pendingNativeTasks.length = 0;
    this.poolServer.dispose();
  }
}
