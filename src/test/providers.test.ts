import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { stubVscode } from './helpers';

stubVscode();
/* eslint-disable @typescript-eslint/no-require-imports */
const info = require('../providers/probes') as typeof import('../providers/probes');
const { scanLoginOutput } = require('../providers/login-scan') as typeof import('../providers/login-scan');
const live = require('../providers/live-checks') as typeof import('../providers/live-checks');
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
    tier: 'paid',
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
  assert.deepEqual(r.account, { name: 'U X', email: 'u@x.y', method: 'Cline account', tier: 'paid' });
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
  assert.deepEqual(r.account, { name: 'A B', email: 'a@b.c', method: 'Meta account', plan: 'No subscription', tier: 'free' });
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

test('tiers: claude plans, console and free', () => {
  const tier = (s: object) => info.parseClaudeStatus(JSON.stringify({ loggedIn: true, ...s })).account?.tier;
  assert.equal(tier({ authMethod: 'claude.ai', subscriptionType: 'pro' }), 'paid');
  assert.equal(tier({ authMethod: 'claude.ai', subscriptionType: 'free' }), 'free');
  assert.equal(tier({ authMethod: 'claude.ai' }), undefined);
  assert.equal(tier({ authMethod: 'console' }), 'paid');
});

test('tiers: muse subscription and cline free models', () => {
  const meta = (subs_active: boolean) => ({ providers: { meta: { mechanism: 'oauth', subs_active } } });
  assert.equal(info.parseMuseAuth(meta(true), false).account?.tier, 'paid');
  assert.equal(info.parseMuseAuth(meta(false), false).account?.tier, 'free');
  assert.ok(info.isFreeModelId('openrouter/free'));
  assert.ok(info.isFreeModelId('deepseek/deepseek-r1:free'));
  assert.ok(!info.isFreeModelId('anthropic/claude-sonnet-5-5'));
  const cline = (model: string) =>
    info.parseClineProviders({
      lastUsedProvider: 'cline',
      providers: { cline: { settings: { model, auth: { accessToken: 'x', metadata: { userInfo: { name: 'N' } } } } } },
    });
  assert.equal(cline('openrouter/free').account?.tier, 'free');
  assert.equal(cline('anthropic/claude-opus-5-5').account?.tier, 'paid');
});

test('opencode: verbose models carry cost, context and capabilities', () => {
  const block = (id: string, input: number, image: boolean) =>
    `${id}\n${JSON.stringify(
      { name: id.split('/')[1], cost: { input, output: input }, limit: { context: 200000 }, capabilities: { reasoning: true, input: { image } } },
      null,
      2
    )}`;
  const models = info.parseOpencodeVerboseModels([block('opencode/big-pickle', 0, false), block('tencent/hy-pro', 1.2, true)].join('\n'));
  assert.deepEqual(models, [
    { id: 'big-pickle', group: 'opencode', label: 'big-pickle', free: true, context: 200000, reasoning: true, vision: false },
    { id: 'hy-pro', group: 'tencent', label: 'hy-pro', free: false, context: 200000, reasoning: true, vision: true },
  ]);
  assert.deepEqual(info.parseOpencodeVerboseModels('opencode/x\nnot json'), []);
});

test('live checks: claude, agy and plain CLI output', () => {
  const ok = live.parseClaudePing(0, JSON.stringify({ is_error: false, result: 'OK', modelUsage: { 'claude-haiku-5-5': {} } }), '');
  assert.deepEqual(ok, { ok: true, model: 'claude-haiku-5-5', message: 'Answered a test request.' });
  assert.equal(live.parseClaudePing(1, JSON.stringify({ is_error: true, result: 'Invalid API key' }), '').message, 'Invalid API key');
  assert.equal(live.parseAgyPing(0, JSON.stringify({ status: 'SUCCESS', response: 'OK\n' }), '').ok, true);
  assert.equal(live.parseAgyPing(1, JSON.stringify({ status: 'ERROR', response: 'Quota exceeded' }), '').message, 'Quota exceeded');
  const oc = live.parsePlainPing(0, '\x1b[0m\n> build · nemotron-3.5-super-vl-free\n\x1b[0m\nOK\n', '');
  assert.equal(oc.ok, true);
  assert.equal(oc.model, 'nemotron-3.5-super-vl-free');
  assert.equal(live.parsePlainPing(0, 'OK\n', '\x1b[0m\n> build · big-pickle\n').model, 'big-pickle');
  assert.deepEqual(live.parsePlainPing(1, '', 'Error: not logged in\n'), { ok: false, message: 'Error: not logged in' });
  assert.equal(live.parsePlainPing(0, 'Sorry, I cannot.', '').ok, false);
});

test('live checks: claude ping stays cheap', () => {
  const args = live.LIVE_CHECKS.claude.args([]);
  for (const flag of ['--tools', '--strict-mcp-config', '--setting-sources', '--model']) assert.ok(args.includes(flag), flag);
  assert.deepEqual(live.LIVE_CHECKS.agy.args([{ id: 'g-high' }, { id: 'g-low' }]).slice(-2), ['--model', 'g-low']);
});
