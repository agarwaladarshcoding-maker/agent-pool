import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as cp from 'child_process';
import * as path from 'path';
import { EventEmitter } from 'events';
import { AGENTS } from '../agents';
import { ChatSession, type ChatSessionEvent } from '../session/chat-session';

class FakePty extends EventEmitter {
  spawned: { args: string[]; cwd: string }[] = [];
  async spawn(opts: { args: string[]; cwd: string }) {
    this.spawned.push(opts);
  }
  write() {}
  resize() {}
  kill() {}
}

function runHook(session: ChatSession, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = cp.spawn(path.join(session.poolServer.tempDir, 'pool'), ['hook'], {
      env: { ...process.env, POOL_SOCKET: session.poolServer.socketPath, POOL_NODE_ID: session.orchestratorNodeId },
    });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`pool hook exited ${code}`))));
    child.stdin.end(JSON.stringify(payload));
  });
}

test('claude gets workspace folders, accept-edits and subagent hooks; --add-dir comes last', () => {
  const args = AGENTS.claude.interactiveArgs({ addDirs: ['/a', '/b'], autoEdit: true, hookCommand: '"/t/pool" hook' });
  assert.deepEqual(args.slice(-4), ['--add-dir', '/a', '--add-dir', '/b']);
  assert.ok(args.includes('acceptEdits'));
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.equal(settings.hooks.SubagentStart[0].hooks[0].command, '"/t/pool" hook');
  assert.ok(!AGENTS.claude.interactiveArgs({}).includes('--permission-mode'));
});

test('antigravity gets workspace folders and accept-edits mode', () => {
  assert.deepEqual(AGENTS.agy.interactiveArgs({ addDirs: ['/a'], autoEdit: true }), ['--mode', 'accept-edits', '--add-dir', '/a']);
});

test('a Claude subagent reported through `pool hook` appears on the map with an arrow, then leaves', async () => {
  const pty = new FakePty();
  const session = new ChatSession({
    chatId: 'c1',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: [],
    cwd: '/work',
    extraDirs: ['/work', '/other'],
    autoEdit: true,
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));
  try {
    session.start();
    await session.onNodeReady(session.orchestratorNodeId, 80, 24);
    const args = pty.spawned[0].args;
    if (process.platform === 'win32') {
      assert.deepEqual(args.slice(-2), ['--add-dir', '/other']);
    } else {
      assert.equal(args[2], '-c');
      assert.match(args[3], /'--add-dir' '\/other'/);
    }
    assert.match(session.getBootstrapMessage(), /Your workspace is "\/work", "\/other"/);

    await runHook(session, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'Find the bug' } });
    await runHook(session, { hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' });
    const add = events.find((e) => e.type === 'node:add' && e.node.native);
    assert.ok(add && add.type === 'node:add');
    assert.equal(add.node.parentId, session.orchestratorNodeId);
    assert.equal(add.node.task, 'Find the bug');
    assert.equal(add.node.title, 'Claude Code subagent · Explore');

    await runHook(session, { hook_event_name: 'SubagentStop', agent_id: 'x1' });
    assert.ok(events.some((e) => e.type === 'node:remove' && e.id === add.node.id));
  } finally {
    session.dispose();
  }
});

test('`pool hook` outside an Agent Pool session exits quietly', async () => {
  const session = new ChatSession({ ptyManager: new FakePty() as never, orchestratorId: 'claude', allowedWorkers: [], cwd: '/w' });
  try {
    const env = { ...process.env };
    delete env.POOL_SOCKET;
    const r = cp.spawnSync(path.join(session.poolServer.tempDir, 'pool'), ['hook'], { input: '{}', env });
    assert.equal(r.status, 0);
  } finally {
    session.dispose();
  }
});
