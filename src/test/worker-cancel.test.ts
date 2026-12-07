import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { AGENTS, type AgentDefinition, type AgentId } from '../agents';
import { parseWebviewMessage } from '../protocol';
import {
  cancelNotice,
  ChatSession,
  pickDiscoveredCliSessionId,
  type ChatSessionEvent,
} from '../session/chat-session';

class FakePtyManager extends EventEmitter {
  public readonly spawned: { id: string; file: string; args: string[]; cwd: string }[] = [];
  public readonly killed: string[] = [];

  async spawn(opts: { id: string; file: string; args: string[]; cwd: string }): Promise<void> {
    this.spawned.push(opts);
  }

  write(): void {}
  resize(): void {}

  kill(id: string): void {
    this.killed.push(id);
  }
}

function makeTestRegistry(overrides: Partial<Record<AgentId, Partial<AgentDefinition>>> = {}): Record<AgentId, AgentDefinition> {
  return {
    claude: { ...AGENTS.claude, ...overrides.claude },
    agy: { ...AGENTS.agy, ...overrides.agy },
    opencode: { ...AGENTS.opencode, ...overrides.opencode },
    cline: { ...AGENTS.cline, ...overrides.cline },
    muse: { ...AGENTS.muse, ...overrides.muse },
  };
}

test('parseWebviewMessage handles worker:cancel validation and trimming', () => {
  assert.deepEqual(parseWebviewMessage({ type: 'worker:cancel', id: 'c1:worker-1', reason: '  wrong file  ' }), {
    type: 'worker:cancel',
    id: 'c1:worker-1',
    reason: 'wrong file',
  });

  assert.deepEqual(parseWebviewMessage({ type: 'worker:cancel', id: 'c1:worker-1' }), {
    type: 'worker:cancel',
    id: 'c1:worker-1',
    reason: '',
  });

  assert.equal(parseWebviewMessage({ type: 'worker:cancel', reason: 'no id' }), null);
  assert.equal(parseWebviewMessage({ type: 'worker:cancel', id: '', reason: 'empty id' }), null);
  assert.equal(parseWebviewMessage({ type: 'worker:cancel', id: 'x'.repeat(201), reason: 'too long' }), null);
  assert.equal(parseWebviewMessage({ type: 'worker:cancel', id: 'c1:worker-1', reason: 'x'.repeat(2001) }), null);
  assert.equal(parseWebviewMessage({ type: 'worker:cancel', id: 'c1:worker-1', reason: 123 }), null);
});

test('cancelNotice formats reason and empty-reason notices', () => {
  assert.equal(
    cancelNotice('stop editing tests'),
    '\n[Agent Pool] The user cancelled this worker before it finished. Their reason: "stop editing tests". Do not re-run this task unless the user asks; tell the user what was done so far.'
  );
  assert.equal(
    cancelNotice('   trimmed   '),
    '\n[Agent Pool] The user cancelled this worker before it finished. Their reason: "trimmed". Do not re-run this task unless the user asks; tell the user what was done so far.'
  );
  assert.equal(
    cancelNotice(''),
    '\n[Agent Pool] The user cancelled this worker before it finished. They gave no reason. Do not re-run this task unless the user asks; tell the user what was done so far.'
  );
  assert.equal(
    cancelNotice('   '),
    '\n[Agent Pool] The user cancelled this worker before it finished. They gave no reason. Do not re-run this task unless the user asks; tell the user what was done so far.'
  );
});

test('ChatSession.cancelWorker kills active worker, emits dim terminal line, and appends cancelNotice on exit', async () => {
  const pty = new FakePtyManager();
  let onWorkerExitCalled = false;
  const session = new ChatSession({
    chatId: 'cancel-1',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: ['claude'],
    cwd: '/work',
    onWorkerExit: () => {
      onWorkerExitCalled = true;
      return 'rate limit';
    },
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  try {
    session.start();
    assert.equal(session.cancelWorker('cancel-1:worker-99', 'nope'), false);
    assert.equal(session.cancelWorker(session.orchestratorNodeId, 'nope'), false);
    assert.deepEqual(pty.killed, []);

    const spawnPromise = (
      session as unknown as {
        handleSpawnRequest: (req: {
          agent: string;
          task: string;
          parentId: string;
        }) => Promise<{ ok: boolean; output?: string; exitCode?: number }>;
      }
    ).handleSpawnRequest({ agent: 'claude', task: 'read repo', parentId: session.orchestratorNodeId });

    const workerId = pty.spawned[0].id;
    pty.emit(
      'data',
      workerId,
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checked src/foo.ts' } },
      }) + '\n'
    );

    assert.equal(session.cancelWorker(workerId, '  need a different fix  '), true);
    assert.deepEqual(pty.killed, [workerId]);

    const ptyLines = events
      .filter((e): e is Extract<ChatSessionEvent, { type: 'pty:data' }> => e.type === 'pty:data' && e.id === workerId)
      .map((e) => e.data);
    assert.ok(ptyLines.some((d) => d.includes('\x1b[90m') && d.includes('[cancelled by user: need a different fix]')));

    pty.emit('exit', workerId, 143);
    const res = await spawnPromise;
    assert.equal(res.ok, true);
    assert.equal(res.exitCode, 143);
    assert.equal(res.output, `Checked src/foo.ts${cancelNotice('need a different fix')}`);
    assert.equal(onWorkerExitCalled, false);
    assert.equal(session.cancelWorker(workerId, 'after exit'), false);

    // Cancel with empty reason
    const spawnEmpty = (
      session as unknown as {
        handleSpawnRequest: (req: {
          agent: string;
          task: string;
          parentId: string;
        }) => Promise<{ ok: boolean; output?: string; exitCode?: number }>;
      }
    ).handleSpawnRequest({ agent: 'claude', task: 'another task', parentId: session.orchestratorNodeId });
    const workerId2 = pty.spawned[1].id;
    assert.equal(session.cancelWorker(workerId2, '   '), true);
    const emptyLines = events
      .filter((e): e is Extract<ChatSessionEvent, { type: 'pty:data' }> => e.type === 'pty:data' && e.id === workerId2)
      .map((e) => e.data);
    assert.ok(emptyLines.some((d) => d.includes('\x1b[90m') && d.includes('[cancelled by user]')));
    pty.emit('exit', workerId2, 1);
    const res2 = await spawnEmpty;
    assert.equal(res2.ok, true);
    assert.equal(res2.exitCode, 1);
    assert.ok(res2.output?.endsWith(cancelNotice('')));
  } finally {
    session.dispose();
  }
});

test('pickDiscoveredCliSessionId picks oldest new id from newest-first list', () => {
  const baseline = new Set(['old-2', 'old-1']);
  assert.equal(pickDiscoveredCliSessionId([], baseline), undefined);
  assert.equal(pickDiscoveredCliSessionId(['old-2', 'old-1'], baseline), undefined);
  assert.equal(pickDiscoveredCliSessionId(['new-1', 'old-2', 'old-1'], baseline), 'new-1');
  assert.equal(pickDiscoveredCliSessionId(['newest', 'middle', 'oldest-new', 'old-2'], baseline), 'oldest-new');
});

test('session discovery runs before first worker spawns and stops permanently if none found', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // 1. Discovers oldest new orchestrator session right before first worker spawns.
  const pty1 = new FakePtyManager();
  let listCalls1 = 0;
  let resolveSecondList!: (ids: string[]) => void;
  const session1 = new ChatSession({
    chatId: 'disc-1',
    ptyManager: pty1 as never,
    orchestratorId: 'opencode',
    allowedWorkers: ['opencode'],
    cwd: '/work',
    agentRegistry: makeTestRegistry({
      opencode: { supportsExplicitSessionId: false, supportsSystemPromptFlag: false },
    }),
    listCliSessionIds: () => {
      listCalls1 += 1;
      if (listCalls1 === 1) return Promise.resolve(['baseline-1']);
      return new Promise((resolve) => {
        resolveSecondList = resolve;
      });
    },
  });
  const events1: ChatSessionEvent[] = [];
  session1.on('ui', (e: ChatSessionEvent) => events1.push(e));

  try {
    session1.start();
    await session1.onNodeReady(session1.orchestratorNodeId, 80, 24);
    assert.equal(pty1.spawned.length, 1);

    const handleSpawn = (
      session1 as unknown as {
        handleSpawnRequest: (req: { agent: string; task: string; parentId: string }) => Promise<unknown>;
      }
    ).handleSpawnRequest.bind(session1);

    const worker1 = handleSpawn({ agent: 'opencode', task: 'task 1', parentId: session1.orchestratorNodeId });
    const worker2 = handleSpawn({ agent: 'opencode', task: 'task 2', parentId: session1.orchestratorNodeId });
    await Promise.resolve();

    // Neither worker PTY spawns until discovery resolves.
    assert.equal(pty1.spawned.length, 1);
    assert.equal(listCalls1, 2);

    resolveSecondList(['newer-session', 'orch-session', 'baseline-1']);
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(session1.cliSessionId, 'orch-session');
    assert.ok(events1.some((e) => e.type === 'session:cliId' && e.cliSessionId === 'orch-session'));
    assert.equal(pty1.spawned.length, 3);

    pty1.emit('exit', pty1.spawned[1].id, 0);
    pty1.emit('exit', pty1.spawned[2].id, 0);
    await Promise.all([worker1, worker2]);
  } finally {
    session1.dispose();
  }

  // 2. If discovery finds nothing before first worker spawns, it stops rather than adopting a worker session later.
  const pty2 = new FakePtyManager();
  let listCalls2 = 0;
  const session2 = new ChatSession({
    chatId: 'disc-2',
    ptyManager: pty2 as never,
    orchestratorId: 'opencode',
    allowedWorkers: ['opencode'],
    cwd: '/work',
    agentRegistry: makeTestRegistry({
      opencode: { supportsExplicitSessionId: false, supportsSystemPromptFlag: false },
    }),
    listCliSessionIds: async () => {
      listCalls2 += 1;
      if (listCalls2 <= 2) return ['baseline-1'];
      return ['worker-session-created-later', 'baseline-1'];
    },
  });

  try {
    session2.start();
    await session2.onNodeReady(session2.orchestratorNodeId, 80, 24);

    const pending = (
      session2 as unknown as {
        handleSpawnRequest: (req: { agent: string; task: string; parentId: string }) => Promise<unknown>;
      }
    ).handleSpawnRequest({ agent: 'opencode', task: 'worker task', parentId: session2.orchestratorNodeId });

    await new Promise((r) => setImmediate(r));
    assert.equal(listCalls2, 2);
    assert.equal(session2.cliSessionId, undefined);
    assert.equal(pty2.spawned.length, 2);

    // Advance timers well past the 6s/8s discovery intervals: must not re-run discovery.
    t.mock.timers.tick(60_000);
    await Promise.resolve();
    assert.equal(listCalls2, 2);
    assert.equal(session2.cliSessionId, undefined);

    pty2.emit('exit', pty2.spawned[1].id, 0);
    await pending;
  } finally {
    session2.dispose();
  }
});
