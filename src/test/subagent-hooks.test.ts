import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { resolveAgentBinary } from '../agents';
import {
  AGY_HOOK_COMMAND,
  AGY_PLUGIN_NAME,
  installAgyPlugin,
} from '../pool/agy-plugin';
import { OPENCODE_PLUGIN_SOURCE, opencodePluginPath } from '../pool/opencode-plugin';
import { ChatSession, type ChatSessionEvent } from '../session/chat-session';

class FakePty extends EventEmitter {
  spawned: { id: string; file: string; args: string[]; cwd: string; env?: Record<string, string>; omitEnv?: string[] }[] = [];
  async spawn(opts: { id: string; file: string; args: string[]; cwd: string; env?: Record<string, string>; omitEnv?: string[] }) {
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

test('agy hooks: invoke_subagent adds native node, child Stop removes it, root/non-idle/errors ignored, nested parent tracked', async () => {
  const pty = new FakePty();
  const session = new ChatSession({
    chatId: 'agy-1',
    ptyManager: pty as never,
    orchestratorId: 'agy',
    allowedWorkers: ['agy'],
    cwd: '/work',
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  const rootId = '0159d97c-0000-4000-8000-000000000001';
  const child1Id = '9447b444-5d32-4017-961d-f4fb4d999712';
  const child2Id = 'a558c555-6e43-4128-a72e-05fc5e000823';

  try {
    session.start();

    // Non-invoke tool call does nothing
    await runHook(session, {
      hookEventName: 'PostToolUse',
      conversationId: rootId,
      rootConversationId: rootId,
      toolCall: { id: 'call_0', name: 'manage_subagents', args: {} },
      error: '',
      result: 'ok',
    });
    assert.equal(events.filter((e) => e.type === 'node:add' && e.node.native).length, 0);

    // Failed invoke_subagent (non-empty error) adds nothing
    await runHook(session, {
      hookEventName: 'PostToolUse',
      conversationId: rootId,
      rootConversationId: rootId,
      toolCall: {
        id: 'call_err',
        name: 'invoke_subagent',
        args: { Prompt: 'Should fail', Role: 'Fail Role', TypeName: 'self' },
      },
      error: 'Subagent launch failed',
      result: `{"conversationId": "${child1Id}"}`,
    });
    assert.equal(events.filter((e) => e.type === 'node:add' && e.node.native).length, 0);

    // Real PostToolUse invoke_subagent payload -> node:add native under orchestrator
    await runHook(session, {
      hookEventName: 'PostToolUse',
      conversationId: rootId,
      rootConversationId: rootId,
      toolCall: {
        id: 'call_161',
        name: 'invoke_subagent',
        args: { Prompt: 'Reply with the word PONG.', Role: 'Ping Responder', TypeName: 'self' },
      },
      error: '',
      result: `Created the following subagent:\n{\n  "conversationId":  "${child1Id}",\n  "logAbsoluteUri": "file:///tmp/log"\n}\nThe subagent will send you a message when done.`,
    });

    const add1 = events.find((e) => e.type === 'node:add' && e.node.native);
    assert.ok(add1 && add1.type === 'node:add');
    assert.equal(add1.node.title, 'Antigravity CLI subagent · Ping Responder');
    assert.equal(add1.node.task, 'Reply with the word PONG.');
    assert.equal(add1.node.parentId, session.orchestratorNodeId);
    assert.equal(add1.node.native, true);

    // Nested subagent invoked by child1 -> parentId must be child1's node id
    await runHook(session, {
      hookEventName: 'PostToolUse',
      conversationId: child1Id,
      rootConversationId: rootId,
      toolCall: {
        id: 'call_162',
        name: 'invoke_subagent',
        args: { Prompt: 'Check nested detail', TypeName: 'research' },
      },
      error: '',
      result: `Created the following subagent:\n{\n  "conversationId": "${child2Id}"\n}`,
    });

    const nativeAdds = events.filter((e): e is Extract<ChatSessionEvent, { type: 'node:add' }> => e.type === 'node:add' && Boolean(e.node.native));
    assert.equal(nativeAdds.length, 2);
    const add2 = nativeAdds[1];
    assert.equal(add2.node.title, 'Antigravity CLI subagent · research');
    assert.equal(add2.node.task, 'Check nested detail');
    assert.equal(add2.node.parentId, add1.node.id);

    // Root Stop must be ignored
    await runHook(session, {
      hookEventName: 'Stop',
      conversationId: rootId,
      rootConversationId: rootId,
      fullyIdle: true,
      terminationReason: 'NO_TOOL_CALL',
    });
    assert.equal(events.filter((e) => e.type === 'node:remove').length, 0);

    // Non-fullyIdle child Stop must be ignored
    await runHook(session, {
      hookEventName: 'Stop',
      conversationId: child1Id,
      rootConversationId: rootId,
      fullyIdle: false,
    });
    assert.equal(events.filter((e) => e.type === 'node:remove').length, 0);

    // Child2 Stop fullyIdle removes child2; child1 Stop fullyIdle removes child1
    await runHook(session, {
      hookEventName: 'Stop',
      conversationId: child2Id,
      rootConversationId: rootId,
      fullyIdle: true,
      terminationReason: 'NO_TOOL_CALL',
    });
    assert.ok(events.some((e) => e.type === 'node:remove' && e.id === add2.node.id));

    await runHook(session, {
      hookEventName: 'Stop',
      conversationId: child1Id,
      rootConversationId: rootId,
      fullyIdle: true,
      terminationReason: 'NO_TOOL_CALL',
    });
    assert.ok(events.some((e) => e.type === 'node:remove' && e.id === add1.node.id));
  } finally {
    session.dispose();
  }
});

test('agy worker spawn omits POOL_SOCKET and hook command is a no-op outside Agent Pool', { skip: process.platform === 'win32' }, async () => {
  const pty = new FakePty();
  const session = new ChatSession({
    chatId: 'agy-w',
    ptyManager: pty as never,
    orchestratorId: 'agy',
    allowedWorkers: ['agy'],
    cwd: '/work',
  });
  try {
    session.start();
    const pending = (
      session as unknown as {
        handleSpawnRequest: (req: { agent: string; task: string; parentId: string }) => Promise<{ ok: boolean }>;
      }
    ).handleSpawnRequest({ agent: 'agy', task: 'check files', parentId: session.orchestratorNodeId });

    assert.equal(pty.spawned.length, 1);
    assert.deepEqual(pty.spawned[0].omitEnv, ['POOL_SOCKET', 'POOL_NODE_ID']);
    assert.equal(pty.spawned[0].env?.OPENCODE_CONFIG_DIR, undefined);

    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${session.poolServer.tempDir}:${process.env.PATH || ''}` };
    delete env.POOL_SOCKET;
    const res = cp.spawnSync('/bin/sh', ['-c', AGY_HOOK_COMMAND], { input: '{"hookEventName":"Stop"}', env });
    assert.equal(res.status, 0);

    pty.emit('exit', pty.spawned[0].id, 0);
    await pending;
  } finally {
    session.dispose();
  }
});

test('agy plugin installer: skips without config dir, installs, is idempotent, updates own, keeps foreign, passes agy validate', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-plugin-test-'));
  try {
    // 1. Skips when ~/.gemini/config is missing
    const homeMissing = path.join(tempRoot, 'no-gemini');
    fs.mkdirSync(homeMissing, { recursive: true });
    assert.equal(installAgyPlugin(homeMissing).result, 'skipped');
    assert.equal(fs.existsSync(path.join(homeMissing, '.gemini', 'config', 'plugins', AGY_PLUGIN_NAME)), false);

    // 2. Installs into temp home when ~/.gemini/config exists
    const home = path.join(tempRoot, 'with-gemini');
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    const first = installAgyPlugin(home);
    assert.equal(first.result, 'installed');
    assert.ok(fs.existsSync(first.pluginFile));
    assert.ok(fs.existsSync(first.hooksFile));

    const manifest = JSON.parse(fs.readFileSync(first.pluginFile, 'utf8'));
    assert.equal(manifest.name, 'agent-pool');
    assert.equal(manifest.version, '1.0.0');
    assert.ok(String(manifest.description).includes('managed-by: agent-pool'));

    const hooks = JSON.parse(fs.readFileSync(first.hooksFile, 'utf8'));
    assert.deepEqual(hooks, {
      'agent-pool': {
        enabled: true,
        PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: AGY_HOOK_COMMAND, timeout: 10 }] }],
        Stop: [{ type: 'command', command: AGY_HOOK_COMMAND, timeout: 10 }],
      },
    });

    // Optional real `agy plugin validate` when `agy` is installed on PATH
    const agyBin = resolveAgentBinary('agy');
    if (agyBin !== 'agy' || cp.spawnSync('which', ['agy']).status === 0) {
      const validate = cp.spawnSync(agyBin, ['plugin', 'validate', '--strict', first.dir], { encoding: 'utf8' });
      assert.equal(validate.status, 0, `agy plugin validate failed: ${validate.stdout}\n${validate.stderr}`);
    }

    // 3. Idempotent ('current')
    assert.equal(installAgyPlugin(home).result, 'current');

    // 4. Updates its own when hooks.json or plugin.json changes (keeping marker in description)
    fs.writeFileSync(first.hooksFile, '{"agent-pool":{"enabled":false}}\n');
    assert.equal(installAgyPlugin(home).result, 'updated');
    assert.deepEqual(JSON.parse(fs.readFileSync(first.hooksFile, 'utf8')), hooks);

    // 5. Keeps a foreign plugin alone (no marker in plugin.json description)
    const foreignManifest = JSON.stringify({ name: 'agent-pool', version: '9.9.9', description: 'User custom plugin' });
    fs.writeFileSync(first.pluginFile, foreignManifest);
    fs.writeFileSync(first.hooksFile, '{"custom":true}');
    assert.equal(installAgyPlugin(home).result, 'kept');
    assert.equal(fs.readFileSync(first.pluginFile, 'utf8'), foreignManifest);
    assert.equal(fs.readFileSync(first.hooksFile, 'utf8'), '{"custom":true}');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('opencode: sets OPENCODE_CONFIG_DIR on orchestrator only, writes plugin with POOL_SOCKET guard, handles start/end hooks', async () => {
  assert.ok(OPENCODE_PLUGIN_SOURCE.includes('POOL_SOCKET'));
  assert.ok(OPENCODE_PLUGIN_SOURCE.includes("tool !== 'task'"));

  const pty = new FakePty();
  const session = new ChatSession({
    chatId: 'oc-1',
    ptyManager: pty as never,
    orchestratorId: 'opencode',
    allowedWorkers: ['opencode'],
    cwd: '/work',
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  try {
    session.start();
    await session.onNodeReady(session.orchestratorNodeId, 80, 24);

    assert.equal(pty.spawned.length, 1);
    const orchSpawn = pty.spawned[0];
    const expectedConfigDir = path.join(session.poolServer.tempDir, 'opencode');
    assert.equal(orchSpawn.env?.OPENCODE_CONFIG_DIR, expectedConfigDir);

    const pluginFile = opencodePluginPath(session.poolServer.tempDir);
    assert.ok(fs.existsSync(pluginFile));
    assert.equal(fs.readFileSync(pluginFile, 'utf8'), OPENCODE_PLUGIN_SOURCE);

    // Worker spawn must NOT get OPENCODE_CONFIG_DIR in env
    const workerPending = (
      session as unknown as {
        handleSpawnRequest: (req: { agent: string; task: string; parentId: string }) => Promise<{ ok: boolean }>;
      }
    ).handleSpawnRequest({ agent: 'opencode', task: 'run sub task', parentId: session.orchestratorNodeId });
    // The first worker waits for the orchestrator's session discovery before it spawns.
    for (let i = 0; i < 50 && pty.spawned.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(pty.spawned[1].env?.OPENCODE_CONFIG_DIR, undefined);
    pty.emit('exit', pty.spawned[1].id, 0);
    await workerPending;

    // Hook start / end payloads via pool hook shim
    await runHook(session, {
      hookEventName: 'OpenCodeTaskStart',
      source: 'opencode',
      callID: 'call_oc_1',
      sessionID: 'ses_root',
      description: 'Inspect tests',
      prompt: 'List failing assertions',
      subagentType: 'explore',
    });

    const add = events.find((e) => e.type === 'node:add' && e.node.native);
    assert.ok(add && add.type === 'node:add');
    assert.equal(add.node.title, 'OpenCode subagent · explore');
    assert.equal(add.node.parentId, session.orchestratorNodeId);
    assert.ok(add.node.task?.includes('Inspect tests'));
    assert.ok(add.node.task?.includes('List failing assertions'));

    await runHook(session, {
      hookEventName: 'OpenCodeTaskEnd',
      source: 'opencode',
      callID: 'call_oc_1',
      sessionID: 'ses_root',
      description: 'Inspect tests',
      prompt: 'List failing assertions',
      subagentType: 'explore',
      childSessionId: 'ses_child_1',
    });
    assert.ok(events.some((e) => e.type === 'node:remove' && e.id === add.node.id));
  } finally {
    session.dispose();
  }
});

test('opencode: executed ESM plugin forwards task tool hooks through pool hook and skips when POOL_SOCKET is unset', async () => {
  const pty = new FakePty();
  const session = new ChatSession({
    chatId: 'oc-exec',
    ptyManager: pty as never,
    orchestratorId: 'opencode',
    allowedWorkers: [],
    cwd: '/work',
    cliSessionId: 'oc-root',
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  try {
    session.start();
    await session.onNodeReady(session.orchestratorNodeId, 80, 24);
    const pluginFile = opencodePluginPath(session.poolServer.tempDir);
    // Write package.json with type:module inside opencode dir for Node's ESM import in this test
    fs.writeFileSync(path.join(session.poolServer.tempDir, 'opencode', 'package.json'), '{"type":"module"}\n');

    const runnerScript = `
      import { AgentPool } from ${JSON.stringify(pluginFile)};
      const hooks = await AgentPool();
      // Non-task tool ignored
      await hooks['tool.execute.before']({ tool: 'bash', sessionID: 's1', callID: 'c_bash' }, { args: { command: 'ls' } });
      // Task tool with POOL_SOCKET triggers start/end
      await hooks['tool.execute.before'](
        { tool: 'task', sessionID: 's1', callID: 'c_task' },
        { args: { description: 'Audit code', prompt: 'Check module', subagent_type: '' } }
      );
      await hooks['tool.execute.after'](
        { tool: 'task', sessionID: 's1', callID: 'c_task', args: { description: 'Audit code', prompt: 'Check module', subagent_type: '' } },
        { title: 'Done', metadata: { parentSessionId: 's1', sessionId: 's_child' }, output: 'ok' }
      );
    `;

    const runModule = (env: NodeJS.ProcessEnv) =>
      new Promise<{ status: number | null; stderr: string }>((resolve) => {
        const child = cp.spawn(process.execPath, ['--input-type=module', '-e', runnerScript], { env });
        let stderr = '';
        child.stderr.on('data', (d) => {
          stderr += d.toString('utf8');
        });
        child.on('exit', (status) => resolve({ status, stderr }));
      });

    const res = await runModule({
      ...process.env,
      PATH: `${session.poolServer.tempDir}:${process.env.PATH || ''}`,
      POOL_SOCKET: session.poolServer.socketPath,
      POOL_NODE_ID: session.orchestratorNodeId,
    });
    assert.equal(res.status, 0, res.stderr);

    const add = events.find((e) => e.type === 'node:add' && e.node.native);
    assert.ok(add && add.type === 'node:add');
    assert.equal(add.node.title, 'OpenCode subagent · task');
    assert.ok(events.some((e) => e.type === 'node:remove' && e.id === add.node.id));
    assert.equal(events.filter((e) => e.type === 'node:add' && e.node.native).length, 1);

    // Without POOL_SOCKET, running the plugin does nothing
    const envNoSock: NodeJS.ProcessEnv = { ...process.env, PATH: `${session.poolServer.tempDir}:${process.env.PATH || ''}` };
    delete envNoSock.POOL_SOCKET;
    const resNoSock = await runModule(envNoSock);
    assert.equal(resNoSock.status, 0, resNoSock.stderr);
    assert.equal(events.filter((e) => e.type === 'node:add' && e.node.native).length, 1);
  } finally {
    session.dispose();
  }
});

test('bonus: claude pool spawn worker subagents appear under worker and are removed on tool_result or worker exit', async () => {
  const pty = new FakePty();
  const session = new ChatSession({
    chatId: 'w-sub',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: ['claude'],
    cwd: '/work',
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  try {
    session.start();
    const pending = (
      session as unknown as {
        handleSpawnRequest: (req: { agent: string; task: string; parentId: string }) => Promise<{ ok: boolean; output?: string }>;
      }
    ).handleSpawnRequest({ agent: 'claude', task: 'investigate codebase', parentId: session.orchestratorNodeId });

    const workerId = pty.spawned[0].id;

    // 1. Streamed content_block + assistant message with same toolu_id -> deduplicated to 1 child node
    pty.emit(
      'data',
      workerId,
      [
        JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Agent', input: {} } },
        }),
        JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: '{"description":"Scan routes","prompt":"Check api.ts","subagent_type":"Explore"}' },
          },
        }),
        JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_1',
                name: 'Agent',
                input: { description: 'Scan routes', prompt: 'Check api.ts', subagent_type: 'Explore' },
              },
            ],
          },
        }),
        '',
      ].join('\n')
    );

    const nativeAdds = () =>
      events.filter((e): e is Extract<ChatSessionEvent, { type: 'node:add' }> => e.type === 'node:add' && Boolean(e.node.native));
    assert.equal(nativeAdds().length, 1);
    const child1 = nativeAdds()[0];
    assert.equal(child1.node.parentId, workerId);
    assert.equal(child1.node.title, 'Claude Code subagent · Explore');
    assert.equal(child1.node.task, 'Scan routes');

    // Non-matching tool_result must not remove child1
    pty.emit(
      'data',
      workerId,
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_other' }] } }) + '\n'
    );
    assert.equal(events.some((e) => e.type === 'node:remove' && e.id === child1.node.id), false);

    // Matching tool_result removes child1
    pty.emit(
      'data',
      workerId,
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }] } }) + '\n'
    );
    assert.ok(events.some((e) => e.type === 'node:remove' && e.id === child1.node.id));

    // 2. Assistant-only Task tool_use without tool_result before worker exits -> removed on worker exit
    pty.emit(
      'data',
      workerId,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_2',
              name: 'Task',
              input: { prompt: 'Run audit', subagent_type: 'Plan' },
            },
          ],
        },
      }) + '\n{"type":"result","result":"All done"}\n'
    );

    assert.equal(nativeAdds().length, 2);
    const child2 = nativeAdds()[1];
    assert.equal(child2.node.parentId, workerId);
    assert.equal(child2.node.title, 'Claude Code subagent · Plan');
    assert.equal(child2.node.task, 'Run audit');

    pty.emit('exit', workerId, 0);
    const res = await pending;
    assert.equal(res.ok, true);
    assert.equal(res.output, 'All done');

    const child2RemoveIdx = events.findIndex((e) => e.type === 'node:remove' && e.id === child2.node.id);
    const workerRemoveIdx = events.findIndex((e) => e.type === 'node:remove' && e.id === workerId);
    assert.ok(child2RemoveIdx !== -1 && workerRemoveIdx !== -1);
    assert.ok(child2RemoveIdx < workerRemoveIdx);
  } finally {
    session.dispose();
  }
});
