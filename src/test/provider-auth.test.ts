import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { stubVscode } from './helpers';

stubVscode();
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parseClaudeStatus, parseOpencodeAuthList } = require('../provider-auth') as typeof import('../provider-auth');

test('claude: signed in with subscription and email', () => {
  assert.deepEqual(
    parseClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'a@b.c' })),
    { status: 'signedIn', detail: 'Claude subscription · max', email: 'a@b.c' }
  );
});

test('claude: console login and signed out', () => {
  assert.equal(parseClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'console' })).detail, 'Anthropic Console');
  assert.deepEqual(parseClaudeStatus(JSON.stringify({ loggedIn: false })), { status: 'signedOut' });
  assert.deepEqual(parseClaudeStatus(JSON.stringify({ loggedIn: 'true' })), { status: 'signedOut' });
});

test('claude: unreadable output is an error, not signed in', () => {
  assert.equal(parseClaudeStatus('Error: not json').status, 'error');
});

test('opencode: counts credentials through ANSI colour codes', () => {
  const out = '\x1b[0m\n┌  Credentials \x1b[90m~/.local/share/opencode/auth.json\n│\n└  2 credentials\n';
  assert.deepEqual(parseOpencodeAuthList(out), { status: 'signedIn', detail: '2 credentials' });
  assert.deepEqual(parseOpencodeAuthList('└  1 credential'), { status: 'signedIn', detail: '1 credential' });
  assert.deepEqual(parseOpencodeAuthList('└  0 credentials'), { status: 'signedOut' });
  assert.deepEqual(parseOpencodeAuthList(''), { status: 'signedOut' });
});
