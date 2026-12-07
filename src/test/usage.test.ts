import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  aggregate,
  claudeUsage,
  parseClaudeTranscript,
  parseClineHistory,
  parseMuseLog,
  parseOpencodeStats,
} from '../providers/usage';
import { installSkill } from '../pool/skill';

const line = (o: object) => JSON.stringify(o);

test('claude transcripts: one call per message id, cache writes count as input', () => {
  const msg = {
    type: 'assistant',
    timestamp: '2026-12-07T10:00:00.000Z',
    message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 7 } },
  };
  const text = [line(msg), line(msg), line({ type: 'user', message: { content: 'usage' } }), 'not json "usage" "assistant"'].join('\n');
  assert.deepEqual(parseClaudeTranscript(text), [
    { at: Date.parse('2026-12-07T10:00:00.000Z'), model: 'claude-sonnet-5-5', input: 102, output: 7, cacheRead: 50 },
  ]);
});

test('claude usage reads recent transcripts under a home folder', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-usage-'));
  const dir = path.join(home, '.claude', 'projects', 'p', 's', 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(
    path.join(dir, 'a.jsonl'),
    line({ type: 'assistant', timestamp: now, message: { id: 'x', model: 'claude-haiku-5-5', usage: { input_tokens: 5, output_tokens: 1 } } })
  );
  const r = await claudeUsage({ method: 'Claude subscription', plan: 'Claude Pro' }, home);
  assert.equal(r.models[0].model, 'claude-haiku-5-5');
  assert.equal(r.costUsd, undefined);
  assert.match(r.costNote, /Included in your Claude Pro/);
});

test('muse logs: model_completed events only, microsecond timestamps', () => {
  const text = [
    line({ recorded_at: 1796644378121917, payload: { event: { kind: 'model_completed', model: 'muse-spark-1.3', usage: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 3 } } } }),
    line({ recorded_at: 1, payload: { event: { kind: 'goal_usage_attribution', model_completed: true } } }),
  ].join('\n');
  assert.deepEqual(parseMuseLog(text), [{ at: 1796644378121, model: 'muse-spark-1.3', input: 10, output: 2, cacheRead: 3 }]);
});

test('opencode stats: per-model box with K/M amounts and cost', () => {
  const box = `
┌──────────────┐
│ MODEL USAGE  │
├──────────────┤
│ opencode/big-pickle            │
│  Messages                    7 │
│  Input Tokens             59.3K │
│  Output Tokens             1.7K │
│  Cache Read               66.6K │
│  Cost                  $0.0000 │
├────────────────────────────────┤
│ tencent/kimi-k3.1-pro          │
│  Messages                1,204 │
│  Input Tokens              2.5M │
│  Output Tokens            12.0K │
│  Cache Read                   0 │
│  Cost                  $1.2500 │
└────────────────────────────────┘
┌──────────────┐
│ TOOL USAGE   │
│ read  12     │`;
  const r = parseOpencodeStats(box);
  assert.deepEqual(r[0], { model: 'tencent/kimi-k3.1-pro', count: 1204, input: 2.5e6, output: 12000, cacheRead: 0, costUsd: 1.25 });
  assert.equal(r[1].model, 'opencode/big-pickle');
  assert.equal(r.length, 2);
});

test('cline history: sessions per provider:model with cost, window applied', () => {
  const rows = [
    { startedAt: '2026-12-07T10:00:00Z', provider: 'cline', model: 'openrouter/free', metadata: { aggregateUsage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 2, totalCost: 0 } } },
    { startedAt: '2026-12-07T11:00:00Z', provider: 'cline', model: 'openrouter/free', metadata: { usage: { inputTokens: 5, outputTokens: 1, totalCost: 0 } } },
    { startedAt: '2026-12-07T12:00:00Z', provider: 'cline', model: 'google/gemini', metadata: { aggregateUsage: { inputTokens: 8, outputTokens: 2, totalCost: 0.03 } } },
    { startedAt: '2020-01-01T00:00:00Z', provider: 'cline', model: 'old', metadata: { aggregateUsage: { inputTokens: 999 } } },
  ];
  const r = parseClineHistory(JSON.stringify(rows), Date.parse('2026-12-01T00:00:00Z'));
  assert.deepEqual(r, [
    { model: 'cline:openrouter/free', count: 2, input: 15, output: 2, cacheRead: 2, costUsd: 0 },
    { model: 'cline:google/gemini', count: 1, input: 8, output: 2, cacheRead: 0, costUsd: 0.03 },
  ]);
  assert.deepEqual(parseClineHistory('nope', 0), []);
});

test('aggregate keeps cost undefined when nothing records it', () => {
  const [m] = aggregate([{ at: 5, model: 'a', input: 1, output: 1, cacheRead: 0 }], 0);
  assert.equal(m.costUsd, undefined);
});

test('skill installs once, updates its own copies, never touches others', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-skill-'));
  const src = path.join(home, 'SKILL.md');
  fs.writeFileSync(src, '---\nname: pool-dispatch\nmetadata:\n  managed-by: agent-pool\n---\nv1');
  fs.mkdirSync(path.join(home, '.claude'));
  const results = (r: ReturnType<typeof installSkill>) => r.map((x) => x.result);
  // No ~/.gemini/config: Antigravity is skipped; ~/.agents is created.
  assert.deepEqual(results(installSkill(home, src)), ['installed', 'skipped', 'installed']);
  assert.deepEqual(results(installSkill(home, src)), ['current', 'skipped', 'current']);
  fs.writeFileSync(src, '---\nname: pool-dispatch\nmetadata:\n  managed-by: agent-pool\n---\nv2');
  // A same-named skill that isn't ours stays as it is.
  fs.writeFileSync(path.join(home, '.agents', 'skills', 'pool-dispatch', 'SKILL.md'), 'my own skill');
  assert.deepEqual(results(installSkill(home, src)), ['updated', 'skipped', 'kept']);
  assert.match(fs.readFileSync(path.join(home, '.claude', 'skills', 'pool-dispatch', 'SKILL.md'), 'utf8'), /v2$/);
  assert.equal(fs.readFileSync(path.join(home, '.agents', 'skills', 'pool-dispatch', 'SKILL.md'), 'utf8'), 'my own skill');
});
