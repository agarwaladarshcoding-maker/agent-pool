import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { stubVscode } from './helpers';

stubVscode();
/* eslint-disable @typescript-eslint/no-require-imports */
const info = require('../provider-info') as typeof import('../provider-info');
const { scanLoginOutput } = require('../provider-auth') as typeof import('../provider-auth');
/* eslint-enable @typescript-eslint/no-require-imports */

test('claude: account, plan and expiry from auth status', () => {
  const r = info.parseClaudeStatus(
    JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      subscriptionType: 'pro',
      email: 'a@b.c',
      orgName: "a@b.c's Organization",
      loginExpiresAt: '2027-01-05T04:24:21.907Z',
    })
  );
  assert.equal(r.status, 'signedIn');
  assert.deepEqual(r.account, {
    email: 'a@b.c',
    org: undefined,
    plan: 'Claude Pro',
    method: 'Claude subscription',
    expiresAt: '2027-01-05T04:24:21.907Z',
  });
  assert.ok(r.models && r.models.length > 0);
});

test('claude: console, bedrock, signed out and garbage', () => {
  assert.equal(info.parseClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'console' })).account?.method, 'Anthropic Console');
  assert.equal(info.parseClaudeStatus(JSON.stringify({ loggedIn: true, apiProvider: 'bedrock' })).account?.method, 'Bedrock');
  assert.equal(info.parseClaudeStatus(JSON.stringify({ loggedIn: 'true' })).status, 'signedOut');
  assert.equal(info.parseClaudeStatus('Error: not json').status, 'error');
});

test('opencode: credentials with their kind, through ANSI colour codes', () => {
  const out =
    '\x1b[0m\n┌  Credentials \x1b[90m~/.local/share/opencode/auth.json\n│\n●  Tencent TokenHub \x1b[90mapi\n│\n●  Anthropic \x1b[90moauth\n│\n└  2 credentials\n';
  assert.deepEqual(info.parseOpencodeAuthList(out), [
    { label: 'Tencent TokenHub', kind: 'API key' },
    { label: 'Anthropic', kind: 'OAuth' },
  ]);
  assert.deepEqual(info.parseOpencodeAuthList('└  0 credentials'), []);
});

test('opencode: models grouped by provider', () => {
  assert.deepEqual(info.parseProviderSlashModels('opencode/big-pickle\ntencent-token-plan/deepseek/deepseek-flash\nnoise'), [
    { id: 'big-pickle', group: 'opencode' },
    { id: 'deepseek/deepseek-flash', group: 'tencent-token-plan' },
  ]);
});

test('agy: usage buckets and models', () => {
  const usage = info.parseAgyUsage(
    JSON.stringify({
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [{ name: 'Weekly Limit Remaining', remaining_fraction: 0.27, reset_time: '2026-12-13T05:22:36Z' }],
            },
          ],
        },
      },
    })
  );
  assert.deepEqual(usage, [{ label: 'Gemini Models · Weekly Limit', remaining: 0.27, resetsAt: '2026-12-13T05:22:36Z' }]);
  assert.equal(info.parseAgyUsage('{"status":"ERROR"}'), undefined);
  assert.deepEqual(info.parseAgyModels('Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n'), [
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  ]);
});

test('cline: account from the OAuth provider, never the tokens', () => {
  const r = info.parseClineProviders({
    lastUsedProvider: 'cline',
    providers: {
      cline: {
        settings: {
          model: 'anthropic/claude-sonnet',
          auth: { accessToken: 'SECRET', metadata: { userInfo: { email: 'u@x.y', name: 'U X' } } },
        },
      },
      openrouter: { settings: { apiKey: 'SECRET2' } },
    },
  });
  assert.equal(r.status, 'signedIn');
  assert.deepEqual(r.account, { name: 'U X', email: 'u@x.y', method: 'Cline account' });
  assert.deepEqual(r.credentials, [
    { label: 'Cline', kind: 'OAuth' },
    { label: 'Openrouter', kind: 'API key' },
  ]);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
  assert.equal(info.parseClineProviders({ providers: {} }).status, 'signedOut');
});

test('muse: account from auth.json, env key, catalog', () => {
  const r = info.parseMuseAuth(
    { providers: { meta: { mechanism: 'oauth', user_full_name: 'A B', user_email: 'a@b.c', subs_active: false } } },
    false
  );
  assert.deepEqual(r.account, { name: 'A B', email: 'a@b.c', method: 'Meta account', plan: 'No subscription' });
  assert.equal(info.parseMuseAuth(undefined, false).status, 'signedOut');
  assert.equal(info.parseMuseAuth(undefined, true).status, 'signedIn');
  assert.deepEqual(
    info.parseMuseCatalog({ rows: [{ model_id: 'muse-wonder-1.0', display_label: 'Wonder', visibility: 'visible' }, { model_id: 'x', visibility: 'hidden' }] }),
    [{ id: 'muse-wonder-1.0', label: 'Wonder' }]
  );
});

test('login output: device code (Muse)', () => {
  const r = scanLoginOutput(
    'Open this page to sign in:\r\n  https://auth.meta.com/oauth/device/?code=RGHL-LCXN\r\nconfirm this code matches:\r\n  RGHL-LCXN\r\n\r\nPress Enter to open it in your browser:'
  );
  assert.deepEqual(r, { url: 'https://auth.meta.com/oauth/device/?code=RGHL-LCXN', userCode: 'RGHL-LCXN', needsCode: false });
});

test('login output: link and paste prompt (Claude), localhost ignored', () => {
  const r = scanLoginOutput(
    "\x1b[2mBrowser didn't open? Use the url below to sign in:\x1b[0m\r\n\r\nhttps://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz\r\n\r\nPaste code here if prompted > "
  );
  assert.equal(r.url, 'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz');
  assert.equal(r.needsCode, true);
  assert.equal(r.userCode, undefined);
  assert.equal(scanLoginOutput('listening on http://localhost:54545/callback').url, undefined);
});
