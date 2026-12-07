import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { KeepAwake, type KeepAwakeChild } from '../keepawake';
import type { KeepAwakeState } from '../protocol';

interface SpawnCall {
  command: string;
  args: readonly string[];
  options: { stdio: 'ignore' };
  child: FakeChild;
}

class FakeChild extends EventEmitter implements KeepAwakeChild {
  readonly kills: Array<NodeJS.Signals | number | undefined> = [];
  throwOnKill = false;

  kill(signal?: NodeJS.Signals | number): boolean {
    this.kills.push(signal);
    if (this.throwOnKill) throw new Error('already dead');
    return true;
  }
}

function makeFakeSpawn() {
  const calls: SpawnCall[] = [];
  const spawn = (command: string, args: readonly string[], options: { stdio: 'ignore' }): KeepAwakeChild => {
    const child = new FakeChild();
    calls.push({ command, args, options, child });
    return child;
  };
  return { spawn, calls };
}

test('start sets endsAt and spawns caffeinate with expected args', () => {
  const { spawn, calls } = makeFakeSpawn();
  const ka = new KeepAwake({ spawn, platform: 'darwin' });
  const events: KeepAwakeState[] = [];
  ka.onChange((s) => events.push(s));

  assert.deepEqual(ka.state(), { endsAt: null, supported: true });

  const before = Date.now();
  ka.start(15);
  const after = Date.now();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/usr/bin/caffeinate');
  assert.deepEqual(calls[0].args, ['-dimsu', '-t', '900']);
  assert.deepEqual(calls[0].options, { stdio: 'ignore' });

  const st = ka.state();
  assert.equal(st.supported, true);
  assert.ok(st.endsAt !== null);
  assert.ok(st.endsAt >= before + 15 * 60_000 && st.endsAt <= after + 15 * 60_000);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], st);
});

test('start twice kills the first child and ignores its late exit', () => {
  const { spawn, calls } = makeFakeSpawn();
  const ka = new KeepAwake({ spawn, platform: 'darwin' });

  ka.start(10);
  ka.start(30);

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].child.kills, ['SIGTERM']);
  assert.deepEqual(calls[1].args, ['-dimsu', '-t', '1800']);

  // A delayed exit from the killed first child must not clear the second run.
  calls[0].child.emit('exit', 0, 'SIGTERM');
  assert.ok(ka.state().endsAt !== null);
  assert.deepEqual(calls[1].child.kills, []);
});

test('stop kills child, clears state, and notifies', () => {
  const { spawn, calls } = makeFakeSpawn();
  const ka = new KeepAwake({ spawn, platform: 'darwin' });
  const events: KeepAwakeState[] = [];
  const unsub = ka.onChange((s) => events.push(s));

  ka.start(5);
  ka.stop();

  assert.deepEqual(calls[0].child.kills, ['SIGTERM']);
  assert.deepEqual(ka.state(), { endsAt: null, supported: true });
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], { endsAt: null, supported: true });

  // Second stop is a no-op; unsub stops notifications.
  unsub();
  ka.stop();
  assert.equal(events.length, 2);
});

test('child exit and error clear state and notify', () => {
  const { spawn, calls } = makeFakeSpawn();
  const ka = new KeepAwake({ spawn, platform: 'darwin' });
  const events: KeepAwakeState[] = [];
  ka.onChange((s) => events.push(s));

  ka.start(1);
  calls[0].child.emit('exit', 0, null);
  assert.deepEqual(ka.state(), { endsAt: null, supported: true });
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], { endsAt: null, supported: true });

  ka.start(2);
  calls[1].child.emit('error', new Error('ENOENT'));
  assert.deepEqual(ka.state(), { endsAt: null, supported: true });
  assert.equal(events.length, 4);
  assert.deepEqual(events[3], { endsAt: null, supported: true });
});

test('unsupported platform does nothing', () => {
  const { spawn, calls } = makeFakeSpawn();
  const ka = new KeepAwake({ spawn, platform: 'linux' });
  const events: KeepAwakeState[] = [];
  ka.onChange((s) => events.push(s));

  assert.deepEqual(ka.state(), { endsAt: null, supported: false });
  ka.start(10);
  ka.stop();

  assert.equal(calls.length, 0);
  assert.deepEqual(ka.state(), { endsAt: null, supported: false });
  assert.equal(events.length, 0);
});

test('dispose stops without throwing even if kill throws', () => {
  const { spawn, calls } = makeFakeSpawn();
  const ka = new KeepAwake({ spawn, platform: 'darwin' });
  ka.start(10);
  calls[0].child.throwOnKill = true;

  assert.doesNotThrow(() => ka.dispose());
  assert.deepEqual(calls[0].child.kills, ['SIGTERM']);
  assert.deepEqual(ka.state(), { endsAt: null, supported: true });
});
