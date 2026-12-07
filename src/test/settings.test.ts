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

test('worker size clamped, rounded, non-numbers dropped, defaults', () => {
  assert.deepEqual(validateSettingsPatch({ workerWidth: 99999 }), { workerWidth: 1400 });
  assert.deepEqual(validateSettingsPatch({ workerWidth: 10 }), { workerWidth: 320 });
  assert.deepEqual(validateSettingsPatch({ workerHeight: 99999 }), { workerHeight: 900 });
  assert.deepEqual(validateSettingsPatch({ workerHeight: 10 }), { workerHeight: 200 });
  assert.deepEqual(validateSettingsPatch({ workerWidth: 565.6 }), { workerWidth: 566 });
  assert.deepEqual(validateSettingsPatch({ workerHeight: 339.4 }), { workerHeight: 339 });
  assert.deepEqual(validateSettingsPatch({ workerWidth: 'big', workerHeight: null }), {});
  assert.equal(DEFAULT_SETTINGS.workerWidth, 560);
  assert.equal(DEFAULT_SETTINGS.workerHeight, 340);
});

test('health check settings accept only known intervals', () => {
  assert.deepEqual(validateSettingsPatch({ healthCheckMinutes: 10, healthCheckLive: true }), { healthCheckMinutes: 10, healthCheckLive: true });
  assert.deepEqual(validateSettingsPatch({ healthCheckMinutes: 7, healthCheckLive: 'yes' }), {});
  assert.equal(DEFAULT_SETTINGS.healthCheckMinutes, 10);
  assert.equal(DEFAULT_SETTINGS.healthCheckLive, false);
  assert.equal(DEFAULT_SETTINGS.workspaceAutoEdit, true);
  assert.deepEqual(validateSettingsPatch({ workspaceAutoEdit: 'no' }), {});
});
