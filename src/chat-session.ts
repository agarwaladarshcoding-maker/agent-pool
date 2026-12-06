import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import {
  AGENTS,
  type AgentDefinition,
  type AgentId,
  buildAugmentedPath,
  listRecentCliSessionIds,
  resolveAgentBinary,
} from './agents';
import { PoolServer, type SpawnRequest, type SpawnResponse } from './pool-server';
import { PtyManager } from './pty-manager';
import { WorkerStreamAdapter } from './stream-formatter';
import { stripAnsi } from './strip-ansi';

export type ChatSessionEvent =
  | {
      type: 'node:add';
      chatId: string;
      node: {
        id: string;
        title: string;
        role: 'orchestrator' | 'worker';
        x: number;
        y: number;
        parentId?: string;
        startedAt: number;
        task?: string;
      };
    }
  | { type: 'node:remove'; chatId: string; id: string }
  | { type: 'pty:data'; chatId: string; id: string; data: string }
  | { type: 'pty:exit'; chatId: string; id: string; exitCode: number }
  | { type: 'session:cliId'; chatId: string; cliSessionId: string };

interface ActiveWorker {
  output: string;
  streamAdapter: WorkerStreamAdapter;
  resolve: (res: SpawnResponse) => void;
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

  private readonly activeWorkers = new Map<string, ActiveWorker>();
  private readonly nodePositions = new Map<string, { x: number; y: number }>();
  private baselineCliSessionIds = new Set<string>();
  private workerCounter = 0;
  private activeWorkerSlots = 0;
  private orchestratorStarted = false;
  private bootstrapSent = false;
  private initialPromptSent = false;
  private bootstrapTimer: NodeJS.Timeout | null = null;
  private discoverTimer: NodeJS.Timeout | null = null;
  private orchOutputBuf = '';
  private disposed = false;

  constructor(opts: {
    chatId?: string;
    ptyManager: PtyManager;
    orchestratorId: AgentId;
    allowedWorkers: AgentId[];
    cwd: string;
    initialPrompt?: string;
    cliSessionId?: string;
    isResume?: boolean;
    agentRegistry?: Record<AgentId, AgentDefinition>;
  }) {
    super();
    this.chatId = opts.chatId ?? 'chat-1';
    this.orchestratorNodeId = `${this.chatId}:orchestrator`;
    this.ptyManager = opts.ptyManager;
    this.orchestratorId = opts.orchestratorId;
    this.allowedWorkers = new Set(opts.allowedWorkers);
    this.cwd = opts.cwd;
    this.initialPrompt = opts.initialPrompt?.trim() || undefined;
    this.isResume = Boolean(opts.isResume && opts.cliSessionId);
    this.agentRegistry = opts.agentRegistry ?? AGENTS;

    const orch = this.agentRegistry[this.orchestratorId];
    if (opts.cliSessionId) {
      this.cliSessionId = opts.cliSessionId;
    } else if (orch?.supportsExplicitSessionId) {
      this.cliSessionId = crypto.randomUUID();
    }

    this.poolServer = new PoolServer((req) => this.handleSpawnRequest(req));

    this.ptyManager.on('data', this.onPtyData);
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
      `You can delegate a task by running \`pool spawn <agent> "<task>"\` in the shell. ` +
      `ONLY the following agents are allowed in this session: ${allowedList}. ` +
      `The command blocks until the worker finishes and prints the result to stdout. ` +
      `STRICT RULE: If the user asks you to spawn or delegate to an agent that is NOT in that allowed list, ` +
      `do NOT substitute or fall back to another allowed agent and do NOT answer on that agent's behalf — ` +
      `instead, clearly tell the user that the requested agent is not allowed in this session (and list which agents are allowed, if any).`
    );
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
      },
    } satisfies ChatSessionEvent);
  }

  public async onNodeReady(id: string, cols: number, rows: number): Promise<void> {
    if (id !== this.orchestratorNodeId || this.orchestratorStarted) return;
    this.orchestratorStarted = true;

    const orch = this.agentRegistry[this.orchestratorId];
    if (!orch) return;

    if (!this.cliSessionId && !orch.supportsExplicitSessionId) {
      const existing = await listRecentCliSessionIds(this.orchestratorId, this.cwd);
      this.baselineCliSessionIds = new Set(existing);
    }

    const bootstrap = this.getBootstrapMessage();
    const args = orch.interactiveArgs({
      bootstrapPrompt: orch.supportsSystemPromptFlag ? bootstrap : undefined,
      sessionId: !this.isResume ? this.cliSessionId : undefined,
      resumeSessionId: this.isResume ? this.cliSessionId : undefined,
    });
    const bin = resolveAgentBinary(orch.binary);

    await this.ptyManager.spawn({
      id: this.orchestratorNodeId,
      file: bin,
      args,
      cwd: this.cwd,
      env: {
        PATH: buildAugmentedPath([this.poolServer.tempDir]),
        POOL_SOCKET: this.poolServer.socketPath,
        POOL_NODE_ID: this.orchestratorNodeId,
      },
      cols: cols || 76,
      rows: rows || 18,
    });

    if (!orch.supportsSystemPromptFlag && !this.bootstrapSent) {
      this.scheduleBootstrap(2800);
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

  private scheduleCliSessionDiscovery(delayMs: number): void {
    if (this.disposed || this.cliSessionId) return;
    if (this.discoverTimer) {
      clearTimeout(this.discoverTimer);
    }
    this.discoverTimer = setTimeout(async () => {
      if (this.disposed || this.cliSessionId) return;
      const latest = await listRecentCliSessionIds(this.orchestratorId, this.cwd);
      const created = latest.find((sid) => !this.baselineCliSessionIds.has(sid));
      if (created && !this.disposed) {
        this.cliSessionId = created;
        this.emit('ui', {
          type: 'session:cliId',
          chatId: this.chatId,
          cliSessionId: created,
        } satisfies ChatSessionEvent);
      } else if (!this.disposed) {
        this.scheduleCliSessionDiscovery(8000);
      }
    }, delayMs);
  }

  private sendLine(text: string): void {
    if (this.disposed) return;
    this.ptyManager.write(this.orchestratorNodeId, text);
    setTimeout(() => {
      if (!this.disposed) {
        this.ptyManager.write(this.orchestratorNodeId, '\r');
      }
    }, 120);
  }

  private scheduleBootstrap(delayMs: number): void {
    if (this.bootstrapSent || this.disposed) return;
    if (this.bootstrapTimer) {
      clearTimeout(this.bootstrapTimer);
    }
    this.bootstrapTimer = setTimeout(() => {
      if (this.bootstrapSent || this.disposed) return;
      this.bootstrapSent = true;
      const bootstrap = this.getBootstrapMessage();
      const text = this.initialPrompt
        ? `${bootstrap} — Now handle this user request: ${this.initialPrompt}`
        : bootstrap;
      this.initialPromptSent = Boolean(this.initialPrompt);
      this.sendLine(text);
    }, delayMs);
  }

  private maybeSendSystemPromptInitialTurn(): void {
    if (!this.initialPrompt || this.initialPromptSent || this.disposed) return;
    const clean = stripAnsi(this.orchOutputBuf);
    if (/trust\s*this\s*folder/i.test(clean) && !clean.includes('shortcuts') && !clean.includes('ClaudeCode')) {
      return;
    }
    if (clean.includes('shortcuts') || clean.includes('Welcome') || clean.includes('ClaudeCode')) {
      this.initialPromptSent = true;
      const promptText = this.initialPrompt;
      setTimeout(() => {
        this.sendLine(promptText);
      }, 900);
    }
  }

  private async handleSpawnRequest(req: SpawnRequest): Promise<SpawnResponse> {
    const agentId = req.agent as AgentId;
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

    const oneShotArgs = agentDef.oneShotArgs(req.task);
    if (!oneShotArgs) {
      return {
        ok: false,
        error: `Agent "${req.agent}" is orchestrator-only and has no one-shot mode.`,
      };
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
        title: agentDef.displayName,
        role: 'worker',
        x: workerPos.x,
        y: workerPos.y,
        parentId: req.parentId,
        startedAt: Date.now(),
        task: req.task,
      },
    } satisfies ChatSessionEvent);

    return new Promise<SpawnResponse>((resolve) => {
      const streamAdapter = new WorkerStreamAdapter(agentDef.oneShotFormat);
      this.activeWorkers.set(workerId, { output: '', streamAdapter, resolve });

      const bin = resolveAgentBinary(agentDef.binary);
      this.ptyManager
        .spawn({
          id: workerId,
          file: bin,
          args: oneShotArgs,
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

  private onPtyData = (id: string, data: string): void => {
    if (this.disposed || !id.startsWith(`${this.chatId}:`)) return;

    if (id === this.orchestratorNodeId) {
      this.orchOutputBuf += data;
      const orch = this.agentRegistry[this.orchestratorId];
      if (orch && !orch.supportsSystemPromptFlag && !this.bootstrapSent) {
        this.scheduleBootstrap(1200);
      } else if (orch && orch.supportsSystemPromptFlag && this.initialPrompt && !this.initialPromptSent) {
        this.maybeSendSystemPromptInitialTurn();
      }
    }

    const worker = this.activeWorkers.get(id);
    if (worker) {
      worker.output += data;
      const formatted = worker.streamAdapter.feed(data);
      if (formatted) {
        this.emit('ui', {
          type: 'pty:data',
          chatId: this.chatId,
          id,
          data: formatted,
        } satisfies ChatSessionEvent);
      }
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
      this.activeWorkers.delete(id);
      this.activeWorkerSlots = Math.max(0, this.activeWorkerSlots - 1);
      this.nodePositions.delete(id);
      this.emit('ui', {
        type: 'node:remove',
        chatId: this.chatId,
        id,
      } satisfies ChatSessionEvent);
      worker.resolve({
        ok: true,
        output: worker.streamAdapter.getFinalOutput(worker.output),
        exitCode,
      });
      return;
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
    if (this.bootstrapTimer) {
      clearTimeout(this.bootstrapTimer);
      this.bootstrapTimer = null;
    }
    if (this.discoverTimer) {
      clearTimeout(this.discoverTimer);
      this.discoverTimer = null;
    }
    this.ptyManager.off('data', this.onPtyData);
    this.ptyManager.off('exit', this.onPtyExit);
    if (this.orchestratorStarted) {
      this.ptyManager.kill(this.orchestratorNodeId);
    }
    for (const [id, worker] of this.activeWorkers.entries()) {
      this.ptyManager.kill(id);
      worker.resolve({ ok: false, error: 'Session disposed before worker completed.' });
    }
    this.activeWorkers.clear();
    this.poolServer.dispose();
  }
}
