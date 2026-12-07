import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { bandOf, buildRoster, detectLimit, listModels, pickModels, resolveModel } from '../model-roster';
import type { ProviderAuthState, ProviderModel } from '../protocol';

const state = (id: ProviderAuthState['id'], models: ProviderModel[], extra: Partial<ProviderAuthState> = {}): ProviderAuthState => ({
  id,
  displayName: id,
  status: 'signedIn',
  models,
  usage: [],
  authKind: '',
  signInMethods: [],
  canSignOut: false,
  health: { running: false, history: [] },
  cooldowns: [],
  ...extra,
});

const CLAUDE = [
  { id: 'claude-opus-5-5' },
  { id: 'claude-fable-5-2' },
  { id: 'claude-sonnet-5-5' },
  { id: 'claude-haiku-5-5' },
];

test('bands from names', () => {
  assert.equal(bandOf({ id: 'claude-opus-5-5' }), 'strong');
  assert.equal(bandOf({ id: 'claude-sonnet-5-5' }), 'balanced');
  assert.equal(bandOf({ id: 'claude-haiku-5-5' }), 'fast');
  assert.equal(bandOf({ id: 'gemini-4-hydrogen-low' }), 'fast');
  assert.equal(bandOf({ id: 'gemini-4-hydrogen-high' }), 'strong');
});

test('picks one model per band, smallest first', () => {
  const picks = pickModels('claude', CLAUDE);
  assert.deepEqual(picks.map((p) => [p.ref, p.band]), [
    ['claude-haiku-5-5', 'fast'],
    ['claude-sonnet-5-5', 'balanced'],
    ['claude-opus-5-5', 'strong'],
  ]);
});

test('free before paid, then small before large', () => {
  const picks = pickModels('opencode', [
    { id: 'big-mini', group: 'paid', free: false },
    { id: 'pro-x', group: 'o', free: true },
    { id: 'plain', group: 'o', free: true },
  ]);
  assert.deepEqual(picks.map((p) => p.ref), ['o/plain', 'o/pro-x', 'paid/big-mini']);
  // A paid account makes models with no price of their own paid; a free account, free.
  assert.equal(pickModels('claude', CLAUDE, 3, { tier: 'paid' })[0].free, false);
  assert.equal(pickModels('muse', [{ id: 'muse-spark-1.3' }], 3, { tier: 'free' })[0].free, true);
});

test('opencode: free first and provider-qualified refs', () => {
  const picks = pickModels('opencode', [
    { id: 'hy-pro', group: 'tencent', free: false },
    { id: 'big-pickle', group: 'opencode', free: true, reasoning: true },
    { id: 'x-pro', group: 'opencode', free: true },
  ]);
  assert.deepEqual(picks.map((p) => p.ref), ['opencode/big-pickle', 'opencode/x-pro', 'tencent/hy-pro']);
});

test('roster stays one line per agent however many models', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ id: `m${i}-mini`, group: 'p', free: i % 2 === 0 }));
  const roster = buildRoster(['opencode', 'claude'], [state('opencode', many), state('claude', CLAUDE, { account: { tier: 'paid' } })]);
  assert.ok(!roster.includes('\n'));
  assert.ok(roster.length < 900, `roster is ${roster.length} chars`);
  assert.match(roster, /\+497 more: pool models opencode/);
  assert.match(roster, /claude \[paid account\]: claude-haiku-5-5 \(fast,paid\)/);
  // Agents with free models come before paid-only ones.
  assert.ok(roster.indexOf('- opencode') < roster.indexOf('- claude'));
});

test('roster marks unusable workers', () => {
  const roster = buildRoster(
    ['muse', 'agy', 'cline'],
    [
      state('muse', [], { status: 'signedOut' }),
      state('agy', [{ id: 'g-low' }], { usage: [{ label: 'Weekly', remaining: 0.05 }] }),
      state('cline', [], { status: 'signedIn' }),
    ]
  );
  assert.match(roster, /muse: UNAVAILABLE \(signed out\)/);
  assert.match(roster, /agy: UNAVAILABLE \(quota almost used up \(Weekly\)\)/);
  assert.match(roster, /cline: default model only/);
});

test('pool models lists and filters; resolveModel checks names', () => {
  const p = state('opencode', [
    { id: 'big-pickle', group: 'opencode', free: true },
    { id: 'hy-pro', group: 'tencent', free: false, vision: true },
  ]);
  assert.match(listModels('opencode', p), /^opencode:opencode\/big-pickle \(balanced,free\)/);
  assert.equal(listModels('opencode', p, 'images'), 'opencode:tencent/hy-pro (strong,paid,images)');
  assert.deepEqual(resolveModel('opencode', p, 'big-pickle'), { ok: true, ref: 'opencode/big-pickle' });
  assert.deepEqual(resolveModel('opencode', p, 'tencent/hy-pro'), { ok: true, ref: 'tencent/hy-pro' });
  const bad = resolveModel('opencode', p, 'gpt-9');
  assert.equal(bad.ok, false);
  assert.deepEqual(resolveModel('cline', state('cline', []), 'anything'), { ok: true, ref: 'anything' });
});

test('limits: quota, rate limit and missing model; long answers ignored', () => {
  assert.equal(detectLimit(1, 'Error: 429 Too Many Requests'), 'quota or rate limit');
  assert.equal(detectLimit(1, 'You have exhausted your weekly quota.'), 'quota or rate limit');
  assert.equal(detectLimit(1, 'Error: model "gpt-9" not found'), 'model unavailable');
  assert.equal(detectLimit(0, 'insufficient credits'), 'quota or rate limit');
  assert.equal(detectLimit(1, 'TypeError: cannot read x'), undefined);
  assert.equal(detectLimit(1, 'Error: { "message": "Unexpected server error. Check server logs." }'), 'server error or outage');
  assert.equal(detectLimit(0, 'Unexpected server error'), undefined);
  assert.equal(detectLimit(1, 'x'.repeat(2000) + ' 503'), undefined);
  assert.equal(detectLimit(0, 'Added retry for the rate limit. '.repeat(40)), undefined);
});

test('resting models leave the pool and are refused', () => {
  const now = Date.now();
  const p = state('opencode', [
    { id: 'a-free', group: 'o', free: true },
    { id: 'b-free', group: 'o', free: true },
  ], { cooldowns: [{ model: 'o/a-free', reason: 'quota or rate limit', since: now, until: now + 60_000 }] });
  const roster = buildRoster(['opencode'], [p]);
  assert.doesNotMatch(roster, /o\/a-free \(/);
  assert.match(roster, /resting: o\/a-free/);
  const r = resolveModel('opencode', p, 'o/a-free');
  assert.equal(r.ok, false);
  // Expired cooldowns no longer count.
  const old = { ...p, cooldowns: [{ model: 'o/a-free', reason: 'x', since: 0, until: now - 1 }] };
  assert.deepEqual(resolveModel('opencode', old, 'o/a-free'), { ok: true, ref: 'o/a-free' });
  const whole = { ...p, cooldowns: [{ model: '', reason: 'quota or rate limit', since: now, until: now + 60_000 }] };
  assert.match(buildRoster(['opencode'], [whole]), /UNAVAILABLE \(quota or rate limit/);
});
