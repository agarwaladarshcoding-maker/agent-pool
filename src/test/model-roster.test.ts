import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { bandOf, buildRoster, listModels, pickModels, resolveModel } from '../model-roster';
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

test('picks one model per band, then fills the cap', () => {
  const picks = pickModels('claude', CLAUDE);
  assert.deepEqual(picks.map((p) => [p.ref, p.band]), [
    ['claude-opus-5-5', 'strong'],
    ['claude-sonnet-5-5', 'balanced'],
    ['claude-haiku-5-5', 'fast'],
  ]);
});

test('opencode: free first and provider-qualified refs', () => {
  const picks = pickModels('opencode', [
    { id: 'hy-pro', group: 'tencent', free: false },
    { id: 'big-pickle', group: 'opencode', free: true, reasoning: true },
    { id: 'x-pro', group: 'opencode', free: true },
  ]);
  assert.equal(picks[0].ref, 'opencode/x-pro');
  assert.ok(picks.some((p) => p.ref === 'opencode/big-pickle'));
});

test('roster stays one line per agent however many models', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ id: `m${i}-mini`, group: 'p', free: i % 2 === 0 }));
  const roster = buildRoster(['opencode', 'claude'], [state('opencode', many), state('claude', CLAUDE, { account: { tier: 'paid' } })]);
  assert.ok(!roster.includes('\n'));
  assert.ok(roster.length < 900, `roster is ${roster.length} chars`);
  assert.match(roster, /\+497 more: pool models opencode/);
  assert.match(roster, /claude \[paid account\]: claude-opus-5-5 \(strong\)/);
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
  assert.match(listModels('opencode', p), /opencode:opencode\/big-pickle \(balanced,free\)/);
  assert.equal(listModels('opencode', p, 'images'), 'opencode:tencent/hy-pro (strong,paid,images)');
  assert.deepEqual(resolveModel('opencode', p, 'big-pickle'), { ok: true, ref: 'opencode/big-pickle' });
  assert.deepEqual(resolveModel('opencode', p, 'tencent/hy-pro'), { ok: true, ref: 'tencent/hy-pro' });
  const bad = resolveModel('opencode', p, 'gpt-9');
  assert.equal(bad.ok, false);
  assert.deepEqual(resolveModel('cline', state('cline', []), 'anything'), { ok: true, ref: 'anything' });
});
