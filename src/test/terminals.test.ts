import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import { AGENTS, type AgentDefinition, type AgentId } from '../agents';
import {
  abbreviateTask,
  buildOrchestratorShellCommand,
  buildWorkerShellCommand,
  ExitMarkerFilter,
  formatDisplayCommand,
  resolvePosixShell,
  shellJoin,
  shellQuote,
} from '../pty/shell-command';
import { PtyManager } from '../pty/pty-manager';
import { ChatSession, type ChatSessionEvent } from '../session/chat-session';
import { WorkerStreamAdapter } from '../session/stream-formatter';

interface SpawnCall {
  id: string;
  file: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  omitEnv?: string[];
  cols?: number;
  rows?: number;
}

class FakePtyManager extends EventEmitter {
  public readonly spawned: SpawnCall[] = [];
  public readonly writes: { id: string; data: string }[] = [];
  public readonly resizes: { id: string; cols: number; rows: number }[] = [];
  public readonly killed: string[] = [];

  async spawn(opts: SpawnCall): Promise<void> {
    this.spawned.push(opts);
  }

  write(id: string, data: string): void {
    this.writes.push({ id, data });
  }

  resize(id: string, cols: number, rows: number): void {
    this.resizes.push({ id, cols, rows });
  }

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

test('shellQuote and shellJoin round-trip special characters through /bin/sh', { skip: process.platform === 'win32' }, () => {
  const samples = [
    '',
    'plain',
    "it's a 'quoted' string",
    "'''",
    'double "quotes" and spaces',
    '$HOME ${PATH} $(uname -a) $((1+2))',
    'backticks `id` `echo oops`',
    'line1\nline2\nline3',
    'tabs\tand\\backslashes\\n;rm -rf / & | > < * ? [a-z]',
    'combo: "\'$PATH\' `date`\nnew line',
  ];

  for (const s of samples) {
    const out = cp.execFileSync('/bin/sh', ['-c', `printf '%s' ${shellQuote(s)}`], { encoding: 'utf8' });
    assert.equal(out, s, `failed round-trip for ${JSON.stringify(s)}`);
  }

  const joined = cp.execFileSync(
    '/bin/sh',
    ['-c', `for a in ${shellJoin(samples)}; do printf '%s\\n---\\n' "$a"; done`],
    { encoding: 'utf8' }
  );
  assert.equal(joined, samples.map((s) => `${s}\n---\n`).join(''));
});

test('abbreviateTask and formatDisplayCommand keep visible commands compact and safe', () => {
  assert.equal(abbreviateTask('  hello\n\tworld  '), 'hello world');
  const long = 'a'.repeat(80);
  const short = abbreviateTask(long, 60);
  assert.equal(short.length, 60);
  assert.ok(short.endsWith('…'));

  const display = formatDisplayCommand('claude', ['--session-id', 'id-1', '--add-dir', '/path/with spaces/$x']);
  assert.equal(display, "claude --session-id id-1 --add-dir '/path/with spaces/$x'");
});

test('ExitMarkerFilter strips markers and parses codes including split chunks', () => {
  const filter = new ExitMarkerFilter();
  assert.deepEqual(filter.feed('hello\x1b]633;AgentPoolExit;0\x07world'), {
    text: 'helloworld',
    exitCodes: [0],
  });
  assert.deepEqual(filter.feed('\x1b]633;AgentPoolExit;130\x07\x1b]633;AgentPoolExit;1\x07'), {
    text: '',
    exitCodes: [130, 1],
  });

  // Split at every single character boundary of the marker + surrounding text.
  const prefix = 'before\x1b[32mok\x1b[0m';
  const marker = '\x1b]633;AgentPoolExit;42\x07';
  const suffix = 'after\x1b]0;title\x07!';
  const full = prefix + marker + suffix;
  for (let i = 1; i < full.length; i++) {
    const f = new ExitMarkerFilter();
    const r1 = f.feed(full.slice(0, i));
    const r2 = f.feed(full.slice(i));
    const tail = f.flush();
    assert.equal(r1.text + r2.text + tail, prefix + suffix, `text mismatch at split ${i}`);
    assert.deepEqual([...r1.exitCodes, ...r2.exitCodes], [42], `code mismatch at split ${i}`);
  }

  // Non-marker OSC 633 sequence split right after prefix must flush intact.
  const f633 = new ExitMarkerFilter();
  assert.deepEqual(f633.feed('a\x1b]633;'), { text: 'a', exitCodes: [] });
  assert.deepEqual(f633.feed('B\x07z'), { text: '\x1b]633;B\x07z', exitCodes: [] });
});

test('buildOrchestratorShellCommand builds valid shell script with visible line, PATH, marker, and exec', { skip: process.platform === 'win32' }, () => {
  const built = buildOrchestratorShellCommand({
    shell: '/bin/zsh',
    bin: '/path with spaces/$bin/claude',
    args: ['--session-id', 'uuid-1', '--append-system-prompt-file', '/tmp/pool dir/p.txt', '--settings', '/tmp/pool dir/s.json'],
    displayBin: 'claude',
    displayArgs: ['--session-id', 'uuid-1'],
    poolDir: "/tmp/pool's dir/$1",
  });

  assert.equal(built.file, '/bin/zsh');
  assert.equal(built.args[0], '-l');
  assert.equal(built.args[1], '-i');
  assert.equal(built.args[2], '-c');
  const script = built.args[3];

  assert.ok(script.includes("'$ claude --session-id uuid-1'"));
  assert.ok(!script.slice(0, script.indexOf(';')).includes('--append-system-prompt-file'));
  assert.ok(!script.slice(0, script.indexOf(';')).includes('--settings'));
  assert.ok(script.includes(`export PATH='/tmp/pool'\\''s dir/$1':"$PATH"`));
  assert.ok(script.includes(`printf '\\033]633;AgentPoolExit;%d\\007' "$?"`));
  assert.ok(script.endsWith(`export PATH='/tmp/pool'\\''s dir/$1':"$PATH"; exec '/bin/zsh' -l -i`));

  // Syntax check generated script under both /bin/sh and /bin/zsh.
  cp.execFileSync('/bin/sh', ['-n', '-c', script]);
  cp.execFileSync('/bin/zsh', ['-n', '-c', script]);
});

test('ChatSession onNodeReady writes Claude prompt/settings files in pool tempDir and uses shell wrapper', { skip: process.platform === 'win32' }, async () => {
  const pty = new FakePtyManager();
  const prevShell = process.env.SHELL;
  process.env.SHELL = '/bin/zsh';
  const session = new ChatSession({
    chatId: 'c-files',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: ['agy'],
    cwd: '/tmp/my workspace',
    extraDirs: ['/tmp/extra dir'],
    autoEdit: true,
  });

  try {
    session.start();
    await session.onNodeReady(session.orchestratorNodeId, 90, 30);

    assert.equal(pty.spawned.length, 1);
    const call = pty.spawned[0];
    assert.equal(call.file, '/bin/zsh');
    assert.equal(call.cwd, '/tmp/my workspace');
    assert.equal(call.env?.POOL_SOCKET, session.poolServer.socketPath);
    assert.equal(call.env?.POOL_NODE_ID, session.orchestratorNodeId);
    assert.ok(call.env?.PATH.startsWith(session.poolServer.tempDir));

    const promptFile = path.join(session.poolServer.tempDir, 'claude-system-prompt.txt');
    const settingsFile = path.join(session.poolServer.tempDir, 'claude-settings.json');
    assert.ok(fs.existsSync(promptFile));
    assert.ok(fs.existsSync(settingsFile));
    assert.equal(fs.readFileSync(promptFile, 'utf8'), session.getBootstrapMessage());

    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.equal(settings.hooks.SubagentStart[0].hooks[0].command, `"${path.join(session.poolServer.tempDir, 'pool')}" hook`);

    const script = call.args[3];
    assert.ok(script.includes('--append-system-prompt-file'));
    assert.ok(script.includes(promptFile));
    assert.ok(script.includes('--settings'));
    assert.ok(script.includes(settingsFile));
    // Bootstrap text and hook JSON are NOT inlined in the shell script.
    assert.ok(!script.includes('STRICT RULE'));
    assert.ok(!script.includes('SubagentStart'));
  } finally {
    session.dispose();
    if (prevShell === undefined) delete process.env.SHELL;
    else process.env.SHELL = prevShell;
  }
});

test('fake CLI exit leaves shell alive, emits node:state running:false, and supports manual restart', async () => {
  const pty = new FakePtyManager();
  const registry = makeTestRegistry({
    claude: {
      supportsSystemPromptFlag: true,
      processPattern: /^fake-cli$/,
    },
  });
  const session = new ChatSession({
    chatId: 'c-state',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: [],
    cwd: '/work',
    agentRegistry: registry,
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  try {
    session.start();
    await session.onNodeReady(session.orchestratorNodeId, 80, 24);
    const id = session.orchestratorNodeId;

    // Shell startup poll before CLI takes foreground does not emit running:false.
    pty.emit('process', id, 'zsh');
    assert.equal(events.filter((e) => e.type === 'node:state').length, 0);

    // CLI comes to foreground -> running:true.
    pty.emit('process', id, 'fake-cli');
    // CLI ends -> split exit marker arrives before poll -> running:false immediately, marker stripped.
    pty.emit('data', id, 'bye!\r\n\x1b]633;AgentPool');
    pty.emit('data', id, 'Exit;7\x07user % ');
    // Poll subsequently reports zsh -> must NOT double-emit running:false.
    pty.emit('process', id, 'zsh');

    // User runs CLI manually a second time -> running:true again -> exits -> running:false.
    pty.emit('process', id, 'fake-cli');
    pty.emit('process', id, 'zsh');

    const states = events.filter((e) => e.type === 'node:state');
    assert.equal(states.length, 4);
    assert.equal(states[0].running, true);
    assert.equal(states[1].running, false);
    assert.equal(states[1].exitCode, 7);
    assert.equal(states[2].running, true);
    assert.equal(states[3].running, false);
    assert.equal(states[3].exitCode, undefined);

    const dataText = events
      .filter((e): e is Extract<ChatSessionEvent, { type: 'pty:data' }> => e.type === 'pty:data')
      .map((e) => e.data)
      .join('');
    assert.equal(dataText, 'bye!\r\nuser % ');
    assert.ok(!dataText.includes('AgentPoolExit'));

    assert.equal(events.some((e) => e.type === 'pty:exit'), false);
    assert.equal(events.some((e) => e.type === 'node:remove' && e.id === id), false);
  } finally {
    session.dispose();
  }
});

test('poll returning shell before exit marker and fast exit before first poll do not double-emit', async () => {
  const pty = new FakePtyManager();
  const registry = makeTestRegistry({
    claude: { processPattern: /^fake-cli$/ },
  });
  const session = new ChatSession({
    chatId: 'c-race',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: [],
    cwd: '/work',
    agentRegistry: registry,
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  try {
    session.start();
    await session.onNodeReady(session.orchestratorNodeId, 80, 24);
    const id = session.orchestratorNodeId;

    // Reverse race: poll sees zsh slightly before exit marker arrives.
    pty.emit('process', id, 'fake-cli');
    pty.emit('process', id, 'zsh');
    pty.emit('data', id, '\x1b]633;AgentPoolExit;0\x07');

    const states = events.filter((e) => e.type === 'node:state');
    assert.equal(states.length, 2);
    assert.equal(states[0].running, true);
    assert.equal(states[1].running, false);
  } finally {
    session.dispose();
  }

  // Fast failure before first process poll.
  const ptyFast = new FakePtyManager();
  const fastSession = new ChatSession({
    chatId: 'c-fast',
    ptyManager: ptyFast as never,
    orchestratorId: 'claude',
    allowedWorkers: [],
    cwd: '/work',
    agentRegistry: registry,
  });
  const fastEvents: ChatSessionEvent[] = [];
  fastSession.on('ui', (e: ChatSessionEvent) => fastEvents.push(e));

  try {
    fastSession.start();
    await fastSession.onNodeReady(fastSession.orchestratorNodeId, 80, 24);
    const id = fastSession.orchestratorNodeId;
    ptyFast.emit('data', id, 'not found\r\n\x1b]633;AgentPoolExit;127\x07');
    ptyFast.emit('process', id, 'zsh');

    const states = fastEvents.filter((e) => e.type === 'node:state');
    assert.equal(states.length, 1);
    assert.equal(states[0].running, false);
    assert.equal(states[0].exitCode, 127);
  } finally {
    fastSession.dispose();
  }
});

test('bootstrap and initial prompt wait until CLI enters foreground and draws visible UI', { skip: process.platform === 'win32' }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // 1. Non-system-prompt CLI (agy): never types into bare shell; waits for visible output after foreground + 1.2s quiet.
  const ptyAgy = new FakePtyManager();
  const agySession = new ChatSession({
    chatId: 'c-boot',
    ptyManager: ptyAgy as never,
    orchestratorId: 'agy',
    allowedWorkers: [],
    cwd: '/work',
    initialPrompt: 'Do task',
    agentRegistry: makeTestRegistry({
      agy: { supportsSystemPromptFlag: false, supportsExplicitSessionId: true, processPattern: /^agy$/ },
    }),
  });

  try {
    agySession.start();
    await agySession.onNodeReady(agySession.orchestratorNodeId, 80, 24);
    // Pre-foreground shell output (even > 40 visible chars) must neither trigger typing nor count toward threshold.
    ptyAgy.emit('data', agySession.orchestratorNodeId, '$ agy --some-long-command-line-with-more-than-forty-characters\r\n');
    t.mock.timers.tick(5000);
    assert.equal(ptyAgy.writes.length, 0, 'must not type bootstrap while bare shell is in front');

    // Now agy enters foreground, emits escape queries only -> still must not type after 1.2s/2.8s.
    ptyAgy.emit('process', agySession.orchestratorNodeId, 'agy');
    ptyAgy.emit('data', agySession.orchestratorNodeId, '\x1b[?1049h\x1b[?25l\x1b]11;?\x07\x1b]10;?\x1b\\\x1b[>0q\x1b[c');
    t.mock.timers.tick(5000);
    assert.equal(ptyAgy.writes.length, 0, 'escape-only output must not trigger bootstrap');

    // Now agy draws real visible UI (>= 40 non-whitespace chars) -> 1200ms quiet -> write, then 120ms -> '\r'.
    ptyAgy.emit('data', agySession.orchestratorNodeId, 'Antigravity CLI ready — type a message to begin working');
    t.mock.timers.tick(1199);
    assert.equal(ptyAgy.writes.length, 0);
    t.mock.timers.tick(1);
    assert.equal(ptyAgy.writes.length, 1);
    assert.match(ptyAgy.writes[0].data, /Do task/);
    t.mock.timers.tick(120);
    assert.equal(ptyAgy.writes.length, 2);
    assert.equal(ptyAgy.writes[1].data, '\r');
  } finally {
    agySession.dispose();
  }

  // 2. Claude initial prompt: Welcome banner before foreground waits until process matches, then 900ms delay.
  const ptyClaude = new FakePtyManager();
  const claudeSession = new ChatSession({
    chatId: 'c-init',
    ptyManager: ptyClaude as never,
    orchestratorId: 'claude',
    allowedWorkers: [],
    cwd: '/work',
    initialPrompt: 'Inspect repo',
  });

  try {
    claudeSession.start();
    await claudeSession.onNodeReady(claudeSession.orchestratorNodeId, 80, 24);
    ptyClaude.emit('data', claudeSession.orchestratorNodeId, 'Welcome to ClaudeCode\r\n');
    t.mock.timers.tick(2000);
    assert.equal(ptyClaude.writes.length, 0);

    ptyClaude.emit('process', claudeSession.orchestratorNodeId, '2.1.337');
    t.mock.timers.tick(899);
    assert.equal(ptyClaude.writes.length, 0);
    t.mock.timers.tick(1);
    assert.equal(ptyClaude.writes[0]?.data, 'Inspect repo');
    t.mock.timers.tick(120);
    assert.equal(ptyClaude.writes[1]?.data, '\r');
  } finally {
    claudeSession.dispose();
  }
});

test('bootstrap waits for >= 40 visible chars + 1.2s quiet, caps constantly re-arming streams at 8s, and falls back at 20s', { skip: process.platform === 'win32' }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // 1. Escape-only and below-threshold output do not trigger; once >= 40 visible chars arrive + 1.2s quiet -> exactly one bootstrap + '\r'.
  const ptyQuiet = new FakePtyManager();
  const quietSession = new ChatSession({
    chatId: 'c-quiet',
    ptyManager: ptyQuiet as never,
    orchestratorId: 'opencode',
    allowedWorkers: [],
    cwd: '/work',
    initialPrompt: 'Fix bug',
    agentRegistry: makeTestRegistry({
      opencode: { supportsSystemPromptFlag: false, supportsExplicitSessionId: false, processPattern: /^opencode$/ },
    }),
  });

  try {
    quietSession.start();
    await quietSession.onNodeReady(quietSession.orchestratorNodeId, 80, 24);
    const id = quietSession.orchestratorNodeId;

    ptyQuiet.emit('process', id, 'opencode');
    // Terminal queries + whitespace + 20 non-whitespace chars (below 40 threshold).
    ptyQuiet.emit('data', id, '\x1b[?1049h\x1b]11;?\x07\x1b]0;opencode\x1b\\\x1b[2J' + '   \r\n\t  ');
    ptyQuiet.emit('data', id, '1234567890 1234567890');
    t.mock.timers.tick(5000);
    assert.equal(ptyQuiet.writes.length, 0);

    // Another 20 non-whitespace chars reaches 40 -> arms 1200ms quiet timer; re-armed by another chunk at 800ms.
    ptyQuiet.emit('data', id, 'abcdefghij klmnopqrst');
    t.mock.timers.tick(800);
    assert.equal(ptyQuiet.writes.length, 0);
    ptyQuiet.emit('data', id, ' > ');
    t.mock.timers.tick(1199);
    assert.equal(ptyQuiet.writes.length, 0);
    t.mock.timers.tick(1);
    assert.equal(ptyQuiet.writes.length, 1);
    assert.match(ptyQuiet.writes[0].data, /Fix bug/);
    t.mock.timers.tick(120);
    assert.equal(ptyQuiet.writes.length, 2);
    assert.equal(ptyQuiet.writes[1].data, '\r');

    // Further output and elapsed time must not send a duplicate bootstrap.
    ptyQuiet.emit('data', id, 'More TUI output after bootstrap was already delivered');
    t.mock.timers.tick(30_000);
    assert.equal(ptyQuiet.writes.length, 2);
  } finally {
    quietSession.dispose();
  }

  // 2. Constantly re-arming stream (e.g. animating spinner) after threshold still sends within the 8s cap.
  const ptySpinner = new FakePtyManager();
  const spinnerSession = new ChatSession({
    chatId: 'c-spin',
    ptyManager: ptySpinner as never,
    orchestratorId: 'opencode',
    allowedWorkers: [],
    cwd: '/work',
    initialPrompt: 'Run tests',
    agentRegistry: makeTestRegistry({
      opencode: { supportsSystemPromptFlag: false, supportsExplicitSessionId: false, processPattern: /^opencode$/ },
    }),
  });

  try {
    spinnerSession.start();
    await spinnerSession.onNodeReady(spinnerSession.orchestratorNodeId, 80, 24);
    const id = spinnerSession.orchestratorNodeId;

    ptySpinner.emit('process', id, 'opencode');
    ptySpinner.emit('data', id, 'OpenCode TUI initialized and rendering status spinner');

    // Keep emitting spinner frames every 500ms so the 1200ms quiet timer never fires on its own.
    for (let ms = 500; ms <= 7500; ms += 500) {
      t.mock.timers.tick(500);
      assert.equal(ptySpinner.writes.length, 0, `should wait while spinner animates at ${ms}ms`);
      ptySpinner.emit('data', id, '\x1b[2K\r⠋ thinking...');
    }

    // At 8000ms since threshold, the 8s cap fires regardless; 120ms later '\r' is sent.
    t.mock.timers.tick(500);
    assert.equal(ptySpinner.writes.length, 1);
    assert.match(ptySpinner.writes[0].data, /Run tests/);
    t.mock.timers.tick(120);
    assert.equal(ptySpinner.writes.length, 2);
    assert.equal(ptySpinner.writes[1].data, '\r');
  } finally {
    spinnerSession.dispose();
  }

  // 3. 20s safety net: if threshold is never reached while still in foreground, send at 20s; exit before 20s cancels it.
  const ptySafety = new FakePtyManager();
  const safetySession = new ChatSession({
    chatId: 'c-safe',
    ptyManager: ptySafety as never,
    orchestratorId: 'cline',
    allowedWorkers: [],
    cwd: '/work',
    initialPrompt: 'Safety check',
    agentRegistry: makeTestRegistry({
      cline: { supportsSystemPromptFlag: false, supportsExplicitSessionId: false, processPattern: /^cline$/ },
    }),
  });

  try {
    safetySession.start();
    await safetySession.onNodeReady(safetySession.orchestratorNodeId, 80, 24);
    const id = safetySession.orchestratorNodeId;

    ptySafety.emit('process', id, 'cline');
    ptySafety.emit('data', id, '\x1b[?25l>');
    t.mock.timers.tick(19_999);
    assert.equal(ptySafety.writes.length, 0);
    t.mock.timers.tick(1);
    assert.equal(ptySafety.writes.length, 1);
    assert.match(ptySafety.writes[0].data, /Safety check/);
    t.mock.timers.tick(120);
    assert.equal(ptySafety.writes.length, 2);
    assert.equal(ptySafety.writes[1].data, '\r');
  } finally {
    safetySession.dispose();
  }

  const ptyExit = new FakePtyManager();
  const exitSession = new ChatSession({
    chatId: 'c-exit-early',
    ptyManager: ptyExit as never,
    orchestratorId: 'muse',
    allowedWorkers: [],
    cwd: '/work',
    initialPrompt: 'Should not type',
    agentRegistry: makeTestRegistry({
      muse: { supportsSystemPromptFlag: false, supportsExplicitSessionId: false, processPattern: /^muse$/ },
    }),
  });

  try {
    exitSession.start();
    await exitSession.onNodeReady(exitSession.orchestratorNodeId, 80, 24);
    const id = exitSession.orchestratorNodeId;

    ptyExit.emit('process', id, 'muse');
    ptyExit.emit('data', id, 'Muse TUI started with enough visible characters to arm timer');
    ptyExit.emit('process', id, 'zsh');
    t.mock.timers.tick(25_000);
    assert.equal(ptyExit.writes.length, 0);
  } finally {
    exitSession.dispose();
  }
});

test('workers run via $SHELL -l -c, emit abbreviated visible command, tolerate motd, and remove node on exit', { skip: process.platform === 'win32' }, async () => {
  const pty = new FakePtyManager();
  const exits: Array<{ agent: AgentId; model: string | undefined; code: number; output: string }> = [];
  const session = new ChatSession({
    chatId: 'c-work',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: ['claude'],
    cwd: '/work',
    onWorkerExit: (agent, model, code, output) => {
      exits.push({ agent, model, code, output });
      return undefined;
    },
  });
  const events: ChatSessionEvent[] = [];
  session.on('ui', (e: ChatSessionEvent) => events.push(e));

  try {
    session.start();
    const longTask = 'Line one\nLine two with $SECRET and ' + 'x'.repeat(100);
    const pending = (
      session as unknown as {
        handleSpawnRequest: (req: { agent: string; task: string; parentId: string }) => Promise<{
          ok: boolean;
          output?: string;
          exitCode?: number;
        }>;
      }
    ).handleSpawnRequest({
      agent: 'claude',
      task: longTask,
      parentId: session.orchestratorNodeId,
    });

    assert.equal(pty.spawned.length, 1);
    const call = pty.spawned[0];
    assert.equal(call.file, resolvePosixShell());
    assert.equal(call.args[0], '-l');
    assert.equal(call.args[1], '-c');
    assert.equal(call.args.length, 2 + 1);
    assert.ok(!call.args[2].includes('exec '));
    assert.deepEqual(call.omitEnv, ['POOL_SOCKET', 'POOL_NODE_ID']);

    const workerId = call.id;
    const initialData = events.find((e) => e.type === 'pty:data' && e.id === workerId);
    assert.ok(initialData && initialData.type === 'pty:data');
    assert.match(initialData.data, /^\x1b\[90m\$ claude /);
    assert.ok(initialData.data.includes('…'));
    assert.ok(!initialData.data.includes('x'.repeat(80)));

    // Shell startup motd + ANSI + JSON stream lines.
    pty.emit(
      'data',
      workerId,
      [
        'Last login: Mon Dec  7 12:00:00 on ttys001',
        '\x1b(B{"type":"system","subtype":"init","cwd":"/work"}',
        'motd\r{"type":"result","result":"Worker finished cleanly"}',
        '',
      ].join('\n')
    );
    pty.emit('exit', workerId, 3);

    const res = await pending;
    assert.equal(res.ok, true);
    assert.equal(res.exitCode, 3);
    assert.equal(res.output, 'Worker finished cleanly');
    assert.equal(exits.length, 1);
    assert.equal(exits[0].code, 3);
    assert.equal(exits[0].output, 'Worker finished cleanly');
    assert.ok(events.some((e) => e.type === 'node:remove' && e.id === workerId));
  } finally {
    session.dispose();
  }
});

test('AgentDefinition processPattern matches measured process names and rejects shell', () => {
  assert.ok(AGENTS.claude.processPattern.test('claude'));
  assert.ok(AGENTS.claude.processPattern.test('2.1.337'));
  assert.ok(!AGENTS.claude.processPattern.test('zsh'));

  assert.ok(AGENTS.agy.processPattern.test('agy'));
  assert.ok(!AGENTS.agy.processPattern.test('zsh'));

  assert.ok(AGENTS.opencode.processPattern.test('opencode'));
  assert.ok(!AGENTS.opencode.processPattern.test('zsh'));

  assert.ok(AGENTS.cline.processPattern.test('cline'));
  assert.ok(AGENTS.cline.processPattern.test('node'));
  assert.ok(!AGENTS.cline.processPattern.test('zsh'));

  assert.ok(AGENTS.muse.processPattern.test('muse'));
  assert.ok(AGENTS.muse.processPattern.test('muse-bin-1.4.25-arm64'));
  assert.ok(!AGENTS.muse.processPattern.test('zsh'));
});

test('buildWorkerShellCommand and WorkerStreamAdapter handle shell startup output safely', () => {
  const w = buildWorkerShellCommand({ shell: '/bin/zsh', bin: '/bin/claude', args: ['-p', "a'b\n$c"] });
  assert.deepEqual(w, {
    file: '/bin/zsh',
    args: ['-l', '-c', "'/bin/claude' '-p' 'a'\\''b\n$c'"],
  });

  const agy = new WorkerStreamAdapter('agy-stream');
  const out = agy.feed(
    'Shell motd line\n' +
      '\x1b(B{"event":"init","init":{"cwd":"/repo"}}\n' +
      'spinner\r{"event":"result","result":{"response":"All good"}}\n'
  );
  assert.match(out, /Shell motd line/);
  assert.match(out, /Antigravity CLI/);
  assert.match(out, /All good/);
  assert.equal(agy.getFinalOutput('fallback'), 'All good');
});

test('dispose kills orchestrator and active workers', async () => {
  const pty = new FakePtyManager();
  const session = new ChatSession({
    chatId: 'c-disp',
    ptyManager: pty as never,
    orchestratorId: 'claude',
    allowedWorkers: ['claude'],
    cwd: '/work',
  });

  session.start();
  await session.onNodeReady(session.orchestratorNodeId, 80, 24);
  const workerPromise = (
    session as unknown as {
      handleSpawnRequest: (req: { agent: string; task: string; parentId: string }) => Promise<{ ok: boolean; error?: string }>;
    }
  ).handleSpawnRequest({
    agent: 'claude',
    task: 'work',
    parentId: session.orchestratorNodeId,
  });

  session.dispose();
  const res = await workerPromise;
  assert.equal(res.ok, false);
  assert.equal(pty.killed.length, 2);
  assert.ok(pty.killed.includes(session.orchestratorNodeId));
});

test('resume passes each CLI its resume arguments inside the shell command', { skip: process.platform === 'win32' }, async () => {
  const cases: Array<{ id: AgentId; expected: RegExp }> = [
    { id: 'claude', expected: /'--resume' 'sid-99'/ },
    { id: 'agy', expected: /'--conversation' 'sid-99'/ },
    { id: 'opencode', expected: /'--session' 'sid-99'/ },
    { id: 'cline', expected: /'--tui' '--id' 'sid-99'/ },
    { id: 'muse', expected: /'resume' 'sid-99'/ },
  ];

  for (const c of cases) {
    const pty = new FakePtyManager();
    const session = new ChatSession({
      chatId: `c-res-${c.id}`,
      ptyManager: pty as never,
      orchestratorId: c.id,
      allowedWorkers: [],
      cwd: '/work',
      cliSessionId: 'sid-99',
      isResume: true,
    });
    try {
      session.start();
      await session.onNodeReady(session.orchestratorNodeId, 80, 24);
      assert.match(pty.spawned[0].args[3], c.expected);
    } finally {
      session.dispose();
    }
  }
});

test('PtyManager + pty-helper emit process, data, and real exit code', { skip: process.platform === 'win32' }, async () => {
  const pty = new PtyManager(path.resolve(__dirname, '..', '..'));
  let output = '';
  const processes: string[] = [];
  let exited: number | undefined;

  pty.on('data', (id: string, chunk: string) => {
    if (id === 't1') output += chunk;
  });
  pty.on('process', (id: string, name: string) => {
    if (id === 't1') processes.push(name);
  });

  const exitPromise = new Promise<number>((resolve) => {
    pty.on('exit', (id: string, code: number) => {
      if (id === 't1') resolve(code);
    });
  });

  try {
    await pty.spawn({
      id: 't1',
      file: '/bin/sh',
      args: ['-c', 'echo hello-pty; sleep 1.2; exit 7'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
    });
    exited = await exitPromise;
    assert.equal(exited, 7);
    assert.match(output, /hello-pty/);
    assert.ok(processes.length >= 1);
  } finally {
    pty.dispose();
  }
});
