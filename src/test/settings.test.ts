import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, SettingsStore, validateSettingsPatch } from '../settings';
import { memento } from './helpers';

test('validate drops unknown keys and wrong types', () => {
  assert.deepEqual(
    validateSettingsPatch({ confirmDelete: true, confirmArchive: 'yes', defaultOrchestrator: 'bash', evil: 1 }),
    { confirmDelete: true }
  );
  assert.deepEqual(validateSettingsPatch(null), {});
  assert.deepEqual(validateSettingsPatch([1, 2]), {});
});

test('defaultWorkers keeps known agents once', () => {
  assert.deepEqual(validateSettingsPatch({ defaultWorkers: ['muse', 'muse', 'x', 3] }), { defaultWorkers: ['muse'] });
});

test('store returns defaults, applies patches and resets', async () => {
  const store = new SettingsStore(memento() as never);
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
  const next = await store.update({ confirmArchive: true, defaultOrchestrator: 'cline' });
  assert.equal(next.confirmArchive, true);
  assert.equal(store.get().defaultOrchestrator, 'cline');
  assert.deepEqual(await store.reset(), DEFAULT_SETTINGS);
});

test('store ignores corrupted saved values', () => {
  const store = new SettingsStore(memento({ 'agentPool.settings.v1': { confirmDelete: 'maybe' } }) as never);
  assert.equal(store.get().confirmDelete, DEFAULT_SETTINGS.confirmDelete);
});

test('card sizes per CLI: clamped, rounded, partial patches keep defaults, junk dropped', () => {
  const sizes = (patch: unknown) => validateSettingsPatch({ cardSizes: patch }).cardSizes;
  assert.deepEqual(sizes({ claude: { width: 99999, height: 10 } })?.claude, { width: 1400, height: 200 });
  assert.deepEqual(sizes({ agy: { width: 565.6, height: 339.4 } })?.agy, { width: 566, height: 339 });
  // Untouched CLIs keep the default size.
  assert.deepEqual(sizes({ agy: { width: 700, height: 500 } })?.opencode, { width: 560, height: 340 });
  // A bad entry is ignored, unknown CLIs are dropped.
  const out = sizes({ claude: { width: 'big', height: null }, nope: { width: 600, height: 400 } });
  assert.deepEqual(out?.claude, { width: 560, height: 340 });
  assert.equal(out && 'nope' in out, false);
  assert.equal(sizes('big'), undefined);
  assert.deepEqual(DEFAULT_SETTINGS.cardSizes.claude, { width: 560, height: 340 });
});

test('health check settings accept only known intervals', () => {
  assert.deepEqual(validateSettingsPatch({ healthCheckMinutes: 10, healthCheckLive: true }), { healthCheckMinutes: 10, healthCheckLive: true });
  assert.deepEqual(validateSettingsPatch({ healthCheckMinutes: 7, healthCheckLive: 'yes' }), {});
  assert.equal(DEFAULT_SETTINGS.healthCheckMinutes, 10);
  assert.equal(DEFAULT_SETTINGS.healthCheckLive, false);
  assert.equal(DEFAULT_SETTINGS.workspaceAutoEdit, true);
  assert.deepEqual(validateSettingsPatch({ workspaceAutoEdit: 'no' }), {});
});
