import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { parseWebviewMessage } from '../protocol';

test('rejects non-objects and unknown types', () => {
  for (const raw of [null, undefined, 'chat:delete', 42, [], {}, { type: 'nope' }, { type: 'account:add' }]) {
    assert.equal(parseWebviewMessage(raw), null);
  }
});

test('keeps only known fields', () => {
  assert.deepEqual(parseWebviewMessage({ type: 'chat:delete', chatId: 'c1', extra: 'x' }), {
    type: 'chat:delete',
    chatId: 'c1',
  });
});

test('chat:start validates agents and drops unknown workers', () => {
  const msg = parseWebviewMessage({
    type: 'chat:start',
    chatId: 'c1',
    title: 'T',
    orchestratorId: 'claude',
    allowedWorkers: ['opencode', 'opencode', 'rm -rf /', 7],
    createdAt: 'yesterday',
  });
  assert.ok(msg && msg.type === 'chat:start');
  assert.deepEqual(msg.allowedWorkers, ['opencode']);
  assert.equal(typeof msg.createdAt, 'number');
  assert.equal(msg.initialPrompt, '');
  assert.equal(parseWebviewMessage({ type: 'chat:start', chatId: 'c1', title: 'T', orchestratorId: 'bash' }), null);
});

test('rejects bad ids, titles and terminal sizes', () => {
  assert.equal(parseWebviewMessage({ type: 'chat:delete', chatId: '' }), null);
  assert.equal(parseWebviewMessage({ type: 'chat:delete', chatId: 'x'.repeat(201) }), null);
  assert.equal(parseWebviewMessage({ type: 'chat:rename', chatId: 'c', title: '   ' }), null);
  assert.equal(parseWebviewMessage({ type: 'pty:resize', id: 'n', cols: -1, rows: 10 }), null);
  assert.equal(parseWebviewMessage({ type: 'pty:resize', id: 'n', cols: 1.5, rows: 10 }), null);
  assert.equal(parseWebviewMessage({ type: 'chat:archive', chatId: 'c', archived: 'yes' }), null);
});

test('provider messages only accept known agents', () => {
  assert.deepEqual(parseWebviewMessage({ type: 'provider:signIn', id: 'claude', method: 'sso' }), {
    type: 'provider:signIn',
    id: 'claude',
    method: 'sso',
  });
  assert.equal(parseWebviewMessage({ type: 'provider:signOut', id: '../../bin/sh' }), null);
  assert.deepEqual(parseWebviewMessage({ type: 'provider:recheck' }), { type: 'provider:recheck' });
  assert.equal(parseWebviewMessage({ type: 'provider:recheck', id: 'gpt' }), null);
  assert.deepEqual(parseWebviewMessage({ type: 'provider:healthCheck', id: 'muse' }), { type: 'provider:healthCheck', id: 'muse' });
  assert.equal(parseWebviewMessage({ type: 'provider:healthCheck', id: 'gpt' }), null);
  assert.deepEqual(parseWebviewMessage({ type: 'provider:submitCode', id: 'claude', code: ' abc#123 ' }), {
    type: 'provider:submitCode',
    id: 'claude',
    code: 'abc#123',
  });
  assert.equal(parseWebviewMessage({ type: 'provider:submitCode', id: 'claude', code: '   ' }), null);
  assert.equal(parseWebviewMessage({ type: 'provider:copy', id: 'muse', what: 'file:///etc/passwd' }), null);
  assert.deepEqual(parseWebviewMessage({ type: 'provider:openUrl', id: 'muse', url: 'https://evil' }), {
    type: 'provider:openUrl',
    id: 'muse',
  });
});
