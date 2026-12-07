import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import {
  AGENTS,
  type AgentDefinition,
  type AgentId,
  buildAugmentedPath,
  listRecentCliSessionIds,
  resolveAgentBinary,
} from '../agents';
import { PoolServer, type SpawnRequest, type SpawnResponse } from '../pool/server';
import { PtyManager } from '../pty/pty-manager';
import { WorkerStreamAdapter } from './stream-formatter';
import { stripAnsi } from '../strip-ansi';

export type { ChatSessionEvent } from '../protocol';
import type { ChatSessionEvent, ProviderAuthState } from '../protocol';
import { buildRoster, listModels, resolveModel } from '../pool/roster';
import { skillBody } from '../pool/skill';


interface ActiveWorker {
  agent: AgentId;
  model?: string;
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
  private readonly providers: () => ProviderAuthState[];
  private readonly onWorkerExit?: (agent: AgentId, model: string | undefined, exitCode: number, output: string) => string | undefined;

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
  private discoverAttempts = 0;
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
    /** The latest provider checks, for the model pool. */
    providers?: () => ProviderAuthState[];
    /** Told when a worker exits; returns a reason if its model hit a limit and now rests. */
    onWorkerExit?: (agent: AgentId, model: string | undefined, exitCode: number, output: string) => string | undefined;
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
    this.providers = opts.providers ?? (() => []);
    this.onWorkerExit = opts.onWorkerExit;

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
    });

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
      `instead, clearly tell the user that the requested agent is not allowed in this session (and list which agents are allowed, if any).` +
      (this.allowedWorkers.size
        ? ` Before your first pool spawn, follow your pool-dispatch skill (if you don't have it, run \`pool skill\`) and run \`pool models\` for the live model pool.`
        : '')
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
      } else if (!this.disposed && ++this.discoverAttempts < 15) {
        // Give up after about two minutes: the session then simply can't be resumed by id.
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
      },
    } satisfies ChatSessionEvent);

    return new Promise<SpawnResponse>((resolve) => {
      const streamAdapter = new WorkerStreamAdapter(agentDef.oneShotFormat);
      this.activeWorkers.set(workerId, { agent: agentId, model, output: '', streamAdapter, resolve });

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
      // Only read until the first prompt goes in; kept short so a long session can't grow it.
      if (!this.bootstrapSent || !this.initialPromptSent) this.orchOutputBuf = (this.orchOutputBuf + data).slice(-64 * 1024);
      else this.orchOutputBuf = '';
      const orch = this.agentRegistry[this.orchestratorId];
      if (orch && !orch.supportsSystemPromptFlag && !this.bootstrapSent) {
        this.scheduleBootstrap(1200);
      } else if (orch && orch.supportsSystemPromptFlag && this.initialPrompt && !this.initialPromptSent) {
        this.maybeSendSystemPromptInitialTurn();
      }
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
      let output = worker.streamAdapter.getFinalOutput(worker.output);
      const limit = this.onWorkerExit?.(worker.agent, worker.model, exitCode, stripAnsi(output));
      if (limit) {
        // Save the orchestrator a lookup: say what happened and what is usable now.
        const name = worker.model ? `${worker.agent}:${worker.model}` : worker.agent;
        output += `\n[Agent Pool] ${name} hit a ${limit} and is resting. Usable now:\n${this.pool()}`;
      }
      worker.resolve({ ok: true, output, exitCode });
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
