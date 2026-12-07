import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  claudeProjectDir,
  readClaudeTitle,
  parseOpencodeTitle,
  parseClineTitle,
  parseAgyTitle,
  cleanTitle,
  cleanPromptTitle,
  isFallbackTitle,
  FirstLineCollector,
  SessionTitleWatcher,
  type SessionTitleSink,
  type SessionTitleSource,
  type SessionTitleSnapshot,
  type Clock,
} from '../session/session-titles';

test('claudeProjectDir turns every non-alphanumeric char into "-"', () => {
  assert.equal(claudeProjectDir('/Users/a/agent-map'), path.join(os.homedir(), '.claude', 'projects', '-Users-a-agent-map'));
});

test('readClaudeTitle: last custom-title wins over last ai-title', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-titles-'));
  const file = path.join(dir, 'abc.jsonl');
  fs.writeFileSync(
    file,
    [
      '{"type":"ai-title","aiTitle":"First AI Title","sessionId":"abc"}',
      '{"type":"message","content":"ignore me","sessionId":"abc"}',
      '{"type":"custom-title","customTitle":"Custom Name","sessionId":"abc"}',
      '{"type":"ai-title","aiTitle":"Later AI Title","sessionId":"abc"}',
    ].join('\n') + '\n',
  );
  assert.equal(await readClaudeTitle(file), 'Custom Name');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readClaudeTitle: falls back to last ai-title, missing file is undefined', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-titles-'));
  const file = path.join(dir, 'abc.jsonl');
  fs.writeFileSync(
    file,
    [
      '{"type":"ai-title","aiTitle":"One","sessionId":"abc"}',
      '{"type":"message","content":"x","sessionId":"abc"}',
      '{"type":"ai-title","aiTitle":"Two","sessionId":"abc"}',
    ].join('\n') + '\n',
  );
  assert.equal(await readClaudeTitle(file), 'Two');
  assert.equal(await readClaudeTitle(path.join(dir, 'missing.jsonl')), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readClaudeTitle: several MB file read from the tail', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-titles-'));
  const file = path.join(dir, 'big.jsonl');
  const padding = '{"type":"message","content":"padding line that takes up some space in the transcript","sessionId":"big"}\n';
  const chunks: string[] = [];
  let size = 0;
  while (size < 2 * 1024 * 1024) {
    chunks.push(padding);
    size += Buffer.byteLength(padding);
  }
  fs.writeFileSync(
    file,
    [
      '{"type":"ai-title","aiTitle":"Early AI","sessionId":"big"}',
      ...chunks,
      '{"type":"custom-title","customTitle":"Tail Custom Name","sessionId":"big"}',
      '{"type":"ai-title","aiTitle":"Very Late AI","sessionId":"big"}',
    ].join('\n') + '\n',
  );
  assert.equal(await readClaudeTitle(file), 'Tail Custom Name');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseOpencodeTitle picks the matching id and ignores default titles', () => {
  const json = JSON.stringify([
    { id: 'a', title: 'New session - 2026-12-07', directory: '/w' },
    { id: 'b', title: 'Real title here' },
  ]);
  assert.equal(parseOpencodeTitle(json, 'b'), 'Real title here');
  assert.equal(parseOpencodeTitle(json, 'a'), undefined);
  assert.equal(parseOpencodeTitle(json, 'z'), undefined);
  assert.equal(parseOpencodeTitle('not json', 'b'), undefined);
});

test('parseClineTitle strips user_input tags and takes the first line', () => {
  const json = JSON.stringify([
    { sessionId: 's1', prompt: '<user_input mode="plan">plan the thing</user_input>\nsecond line' },
    { sessionId: 's2', prompt: 'plain prompt' },
  ]);
  assert.equal(parseClineTitle(json, 's1'), 'Plan the thing');
  assert.equal(parseClineTitle(json, 's2'), 'Plain prompt');
  assert.equal(parseClineTitle(json, 'nope'), undefined);
  assert.equal(parseClineTitle('not json', 's1'), undefined);
});

test('parseAgyTitle takes the TITLE column after the status word', () => {
  const text = [
    'ID  SIZE  MODIFIED  STATUS  TITLE',
    '285f740b-b925-449c-a273-0283d2dd5ed2  10.6 MB   2026-10-04 18:41  idle    Fix Barge Eval Runner',
    'aaaa1111-b925-449c-a273-0283d2dd5ed2   1 MB   2026-01-01 00:00  busy    Work in progress…',
  ].join('\n');
  assert.equal(parseAgyTitle(text, '285f740b-b925-449c-a273-0283d2dd5ed2'), 'Fix Barge Eval Runner');
  assert.equal(parseAgyTitle(text, 'aaaa1111-b925-449c-a273-0283d2dd5ed2'), 'Work in progress');
  assert.equal(parseAgyTitle(text, 'missing'), undefined);
  assert.equal(parseAgyTitle('', 'x'), undefined);
});

test('isFallbackTitle recognizes fallback names only', () => {
  assert.ok(isFallbackTitle('agent-map · 9:41 AM'));
  assert.ok(isFallbackTitle('my-project · 11:05 PM'));
  assert.ok(isFallbackTitle('Claude Code session'));
  assert.ok(isFallbackTitle('Antigravity CLI session'));
  assert.ok(isFallbackTitle('OpenCode session'));
  assert.ok(isFallbackTitle('Cline session'));
  assert.ok(isFallbackTitle('Muse Code session'));
  assert.ok(isFallbackTitle('Claude Code session'));
  assert.ok(!isFallbackTitle('Debug the login session'));
  assert.ok(!isFallbackTitle('Untitled'));
  assert.ok(!isFallbackTitle('Custom Name'));
  assert.ok(!isFallbackTitle('Fix the bug'));
  assert.ok(!isFallbackTitle(''));
});

test('cleanTitle (light) only collapses, trims and caps; it never splits on punctuation', () => {
  assert.equal(cleanTitle('   spaced   out  '), 'spaced out');
  assert.equal(cleanTitle(''), '');
  assert.equal(cleanTitle('Fix v1.2 bug'), 'Fix v1.2 bug');
  assert.equal(cleanTitle('fix v1.2 bug now. then deploy'), 'fix v1.2 bug now. then deploy');
  const long = 'this is a very long sentence that keeps going and going and going and going';
  assert.equal(cleanTitle(long), 'this is a very long sentence that keeps going and going a...');
  assert.equal(cleanTitle(long).length, 60);
  assert.equal(cleanTitle('short'), 'short');
});

test('cleanPromptTitle strips openers, takes the first sentence and sentence-cases', () => {
  assert.equal(cleanPromptTitle('   please   write the thing   '), 'Write the thing');
  assert.equal(cleanPromptTitle('spaced   out  '), 'Spaced out');
  assert.equal(cleanPromptTitle(''), '');
  assert.equal(cleanPromptTitle('please fix the bug now. then deploy'), 'Fix the bug now');
  const long = 'this is a very long sentence that keeps going and going and going and going';
  assert.equal(cleanPromptTitle(long), 'This is a very long sentence that keeps going and going a...');
  assert.equal(cleanPromptTitle(long).length, 60);
  assert.equal(cleanPromptTitle('short'), 'Short');
});

test('FirstLineCollector: backspaces, escapes, paste, slashes, empty lines, CR', () => {
  const c = new FirstLineCollector();
  c.feed('he');
  c.feed('\x7f');
  c.feed('l');
  c.feed('\b');
  assert.equal(c.feed('ollo\r'), 'Hollo');
  assert.equal(c.result, 'Hollo');

  const c2 = new FirstLineCollector();
  assert.equal(c2.feed('\x1b[Ahello\r'), 'Hello'); // CSI up-arrow skipped
  assert.equal(c2.result, 'Hello');

  const c3 = new FirstLineCollector();
  assert.equal(c3.feed('\x1bOx\r'), undefined); // ESC O x is an escape sequence, nothing committed
  assert.equal(c3.feed('done\r'), 'Done');

  const c4 = new FirstLineCollector();
  assert.equal(c4.feed('\x00\x01hel\x08o\r'), 'Heo'); // C0 skipped, \b removes l

  const c5 = new FirstLineCollector();
  assert.equal(c5.feed('a\x1b[200~b c\x1b[201~d\r'), 'Ab cd'); // paste markers dropped, text kept

  const c6 = new FirstLineCollector();
  assert.equal(c6.feed('/pool spawn x\r'), undefined); // slash command skipped
  assert.equal(c6.feed('\r'), undefined); // empty line skipped
  assert.equal(c6.feed('   \r'), undefined); // whitespace-only line skipped
  assert.equal(c6.feed('real thing\r'), 'Real thing');
  assert.equal(c6.result, 'Real thing');

  // Once a result exists, further input is ignored.
  assert.equal(c6.feed('ignored\r'), 'Real thing');
});

test('SessionTitleWatcher schedules at ~10s, ~30s, then every 60s', async () => {
  const posts: unknown[] = [];
  let titleForCalls = 0;
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'Untitled',
    titleAutoGenerated: true,
    cliSessionId: 'cli-1',
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const source: SessionTitleSource = {
    titleFor: async () => {
      titleForCalls++;
      return 'Computed Title';
    },
  };
  const sink: SessionTitleSink = {
    current: () => state,
    post: (m) => posts.push(m),
    save: async (_id, title) => {
      state.title = title;
    },
  };

  const timerDelays: number[] = [];
  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb, ms) => {
      const id = ++nextId;
      timers.set(id, cb);
      timerDelays.push(ms);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  w.startSession('c1');
  assert.equal(timerDelays[0], 10_000);

  const run = async (id: number) => {
    const cb = timers.get(id);
    assert.ok(cb);
    timers.delete(id);
    cb();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  await run(nextId);
  assert.equal(titleForCalls, 1);
  assert.equal(posts.length, 1);
  assert.equal(state.title, 'Computed Title');
  assert.equal(timerDelays[timerDelays.length - 1], 20_000); // 10s + 20s = 30s total

  await run(nextId);
  assert.equal(titleForCalls, 2);
  assert.equal(posts.length, 1); // title now matches saved title, nothing re-sent
  assert.equal(timerDelays[timerDelays.length - 1], 60_000);

  await run(nextId);
  assert.equal(titleForCalls, 3);
  assert.equal(timerDelays[timerDelays.length - 1], 60_000);

  w.stopSession('c1');
  assert.equal(timers.size, 0);
  w.dispose();
});

test('SessionTitleWatcher: renamed session is never checked or overwritten', async () => {
  const source: SessionTitleSource = {
    titleFor: async () => {
      throw new Error('must not be called for a renamed session');
    },
  };
  const posts: unknown[] = [];
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'My Name',
    titleAutoGenerated: false,
    cliSessionId: 'cli-1',
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const sink: SessionTitleSink = {
    current: () => state,
    post: (m) => posts.push(m),
    save: async () => {
      throw new Error('must not save');
    },
  };

  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb) => {
      const id = ++nextId;
      timers.set(id, cb);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  w.sessionRenamed('c1'); // user renamed it before/around start
  w.startSession('c1');
  assert.equal(timers.size, 1);
  const id = nextId;
  const cb = timers.get(id)!;
  timers.delete(id);
  cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(posts.length, 0);
  w.dispose();
});

test('SessionTitleWatcher: no cliSessionId means no check', async () => {
  let called = false;
  const source: SessionTitleSource = {
    titleFor: async () => {
      called = true;
      return 'x';
    },
  };
  const posts: unknown[] = [];
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'Untitled',
    titleAutoGenerated: true,
    cliSessionId: undefined,
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const sink: SessionTitleSink = {
    current: () => state,
    post: (m) => posts.push(m),
    save: async () => {},
  };

  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb) => {
      const id = ++nextId;
      timers.set(id, cb);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  w.startSession('c1');
  const id = nextId;
  const cb = timers.get(id)!;
  timers.delete(id);
  cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(called, false);
  assert.equal(posts.length, 0);
  w.dispose();
});

test('SessionTitleWatcher: first typed line triggers a soon check', async () => {
  const posts: unknown[] = [];
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'Untitled',
    titleAutoGenerated: true,
    cliSessionId: 'cli-1',
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const source: SessionTitleSource = {
    titleFor: async () => 'From Prompt',
  };
  const sink: SessionTitleSink = {
    current: () => state,
    post: (m) => posts.push(m),
    save: async (_id, title) => {
      state.title = title;
    },
  };

  const timerDelays: number[] = [];
  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb, ms) => {
      const id = ++nextId;
      timers.set(id, cb);
      timerDelays.push(ms);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  const line = w.feedInput('c1', 'hello world\r');
  assert.equal(line, 'Hello world');
  assert.equal(timerDelays[timerDelays.length - 1], 1_000);
  const id = nextId;
  const cb = timers.get(id)!;
  timers.delete(id);
  cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(posts, [{ type: 'session:title', chatId: 'c1', title: 'From Prompt' }]);
  w.dispose();
});

test('SessionTitleWatcher.refreshSaved only refreshes auto-titled sessions with a cliSessionId', async () => {
  let called = 0;
  const source: SessionTitleSource = {
    titleFor: async () => {
      called++;
      return 'Refreshed';
    },
  };
  const posts: unknown[] = [];
  const snapshots: SessionTitleSnapshot[] = [
    { id: 's1', title: 'A', titleAutoGenerated: true, cliSessionId: 'c1', orchestratorId: 'claude', workspacePath: '/w' },
    { id: 's2', title: 'B', titleAutoGenerated: false, cliSessionId: 'c2', orchestratorId: 'claude', workspacePath: '/w' },
    { id: 's3', title: 'C', titleAutoGenerated: true, cliSessionId: undefined, orchestratorId: 'claude', workspacePath: '/w' },
  ];
  const sink: SessionTitleSink = {
    current: (chatId) => snapshots.find((s) => s.id === chatId),
    post: (m) => posts.push(m),
    save: async () => {},
  };

  const w = new SessionTitleWatcher(source, sink, {
    setTimeout,
    clearTimeout: (id: unknown) => void globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  w.refreshSaved(snapshots);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(called, 1);
  assert.deepEqual(posts, [{ type: 'session:title', chatId: 's1', title: 'Refreshed' }]);
  w.dispose();
});

test('SessionTitleWatcher: first typed line becomes the title when there is no cliSessionId and the title is a fallback', async () => {
  const posts: unknown[] = [];
  let titleForCalls = 0;
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'agent-map · 9:41 AM',
    titleAutoGenerated: true,
    cliSessionId: undefined,
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const source: SessionTitleSource = {
    titleFor: async () => {
      titleForCalls++;
      return 'must not be called without a cli session id';
    },
  };
  const sink: SessionTitleSink = {
    current: () => state,
    post: (m) => posts.push(m),
    save: async (_id, title) => {
      state.title = title;
    },
  };

  const timerDelays: number[] = [];
  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb, ms) => {
      const id = ++nextId;
      timers.set(id, cb);
      timerDelays.push(ms);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  const line = w.feedInput('c1', 'fix the bug\r');
  assert.equal(line, 'Fix the bug');
  assert.equal(timerDelays[timerDelays.length - 1], 1_000);
  const id = nextId;
  const cb = timers.get(id)!;
  timers.delete(id);
  cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(titleForCalls, 0);
  assert.deepEqual(posts, [{ type: 'session:title', chatId: 'c1', title: 'Fix the bug' }]);
  assert.equal(state.title, 'Fix the bug');
  w.dispose();
});

test('SessionTitleWatcher: first typed line is ignored when the current title is not a fallback', async () => {
  let titleForCalls = 0;
  const posts: unknown[] = [];
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'Custom Name',
    titleAutoGenerated: true,
    cliSessionId: undefined,
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const source: SessionTitleSource = {
    titleFor: async () => {
      titleForCalls++;
      return 'x';
    },
  };
  const sink: SessionTitleSink = {
    current: () => state,
    post: (m) => posts.push(m),
    save: async () => {},
  };

  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb) => {
      const id = ++nextId;
      timers.set(id, cb);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  w.feedInput('c1', 'fix the bug\r');
  const id = nextId;
  const cb = timers.get(id)!;
  timers.delete(id);
  cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(titleForCalls, 0);
  assert.equal(posts.length, 0);
  assert.equal(state.title, 'Custom Name');
  w.dispose();
});

test('SessionTitleWatcher: CLI title wins over the first typed line', async () => {
  const posts: unknown[] = [];
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'agent-map · 9:41 AM',
    titleAutoGenerated: true,
    cliSessionId: 'cli-1',
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const source: SessionTitleSource = {
    titleFor: async () => 'Cli Title',
  };
  const sink: SessionTitleSink = {
    current: () => state,
    post: (m) => posts.push(m),
    save: async (_id, title) => {
      state.title = title;
    },
  };

  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb) => {
      const id = ++nextId;
      timers.set(id, cb);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  w.feedInput('c1', 'fix the bug\r');
  const id = nextId;
  const cb = timers.get(id)!;
  timers.delete(id);
  cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(posts, [{ type: 'session:title', chatId: 'c1', title: 'Cli Title' }]);
  w.dispose();
});

test('SessionTitleWatcher: stops rescheduling when the session is no longer saved', async () => {
  let live = true;
  const state: SessionTitleSnapshot = {
    id: 'c1',
    title: 'Untitled',
    titleAutoGenerated: true,
    cliSessionId: 'cli-1',
    orchestratorId: 'claude',
    workspacePath: '/w',
  };
  const source: SessionTitleSource = {
    titleFor: async () => 'Computed Title',
  };
  const posts: unknown[] = [];
  const sink: SessionTitleSink = {
    current: () => (live ? state : undefined),
    post: (m) => posts.push(m),
    save: async () => {},
  };

  const timers = new Map<number, () => void>();
  let nextId = 0;
  const clock: Clock = {
    setTimeout: (cb) => {
      const id = ++nextId;
      timers.set(id, cb);
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };

  const w = new SessionTitleWatcher(source, sink, clock);
  w.startSession('c1');
  assert.equal(timers.size, 1);
  live = false; // session was deleted / disposed before the check runs
  const id = nextId;
  const cb = timers.get(id)!;
  timers.delete(id);
  cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(posts.length, 0);
  assert.equal(timers.size, 0); // no reschedule once the session is gone
  w.dispose();
});
