import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { stripAnsi } from '../strip-ansi';
import type { AgentId, ModelTokenUsage, ProviderAccount, TokenUsageReport } from '../protocol';
import type { RunFn } from './probes';

/**
 * Tokens and cost per model over the last N days, read from each CLI's own records:
 * Claude Code and Muse transcripts on disk, `opencode stats` and `cline history`.
 * Antigravity keeps no readable per-model log; its quota is shown from `agy usage` instead.
 * Transcript files are parsed once and re-read only when they change.
 */

export const USAGE_DAYS = 30;
const DAY_MS = 86_400_000;

/** One model call. */
export interface UsageEvent {
  at: number;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  costUsd?: number;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** Sums events per model, most used (by tokens) first. */
export function aggregate(events: UsageEvent[], since: number): ModelTokenUsage[] {
  const by = new Map<string, ModelTokenUsage>();
  for (const e of events) {
    if (e.at < since) continue;
    const m = by.get(e.model) ?? { model: e.model, count: 0, input: 0, output: 0, cacheRead: 0 };
    m.count++;
    m.input += e.input;
    m.output += e.output;
    m.cacheRead += e.cacheRead;
    if (e.costUsd !== undefined) m.costUsd = (m.costUsd ?? 0) + e.costUsd;
    by.set(e.model, m);
  }
  return [...by.values()].sort((a, b) => b.input + b.output - (a.input + a.output));
}

const totalCost = (models: ModelTokenUsage[]) =>
  models.some((m) => m.costUsd !== undefined) ? models.reduce((s, m) => s + (m.costUsd ?? 0), 0) : undefined;

/* ---------- transcript files, cached by mtime ---------- */

const fileCache = new Map<string, { mtimeMs: number; size: number; events: UsageEvent[] }>();

/** Reads files one at a time (async, so the extension host never stalls), reusing unchanged ones. */
async function eventsOf(files: string[], parse: (text: string) => UsageEvent[]): Promise<UsageEvent[]> {
  const all: UsageEvent[] = [];
  for (const file of files) {
    try {
      const st = await fs.promises.stat(file);
      let hit = fileCache.get(file);
      if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
        hit = { mtimeMs: st.mtimeMs, size: st.size, events: parse(await fs.promises.readFile(file, 'utf8')) };
        fileCache.set(file, hit);
      }
      all.push(...hit.events);
    } catch {
      // gone or unreadable: skip it
    }
  }
  return all;
}

/** .jsonl files under `dir` changed since `since`, at most `depth` folders down. */
function recentJsonl(dir: string, since: number, depth: number, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0) recentJsonl(p, since, depth - 1, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      try {
        if (fs.statSync(p).mtimeMs >= since) out.push(p);
      } catch {
        // gone
      }
    }
  }
  return out;
}

/* ---------- Claude Code ---------- */

/** Parses a Claude Code transcript: one usage per API message (lines repeat it per block). */
export function parseClaudeTranscript(text: string): UsageEvent[] {
  const seen = new Set<string>();
  const events: UsageEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
    let r: Record<string, unknown> | undefined;
    try {
      r = obj(JSON.parse(line));
    } catch {
      continue;
    }
    const msg = obj(r?.message);
    const usage = obj(msg?.usage);
    const model = typeof msg?.model === 'string' ? msg.model : undefined;
    if (r?.type !== 'assistant' || !usage || !model || model === '<synthetic>') continue;
    const id = String(msg?.id ?? r?.requestId ?? r?.uuid ?? '');
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    events.push({
      at: Date.parse(String(r.timestamp ?? '')) || 0,
      model,
      input: num(usage.input_tokens) + num(usage.cache_creation_input_tokens),
      output: num(usage.output_tokens),
      cacheRead: num(usage.cache_read_input_tokens),
    });
  }
  return events;
}

export async function claudeUsage(account: ProviderAccount | undefined, home = os.homedir(), days = USAGE_DAYS): Promise<TokenUsageReport> {
  const since = Date.now() - days * DAY_MS;
  const files = recentJsonl(path.join(home, '.claude', 'projects'), since, 4);
  const models = aggregate(await eventsOf(files, parseClaudeTranscript), since);
  const subscription = account?.method === 'Claude subscription';
  return {
    days,
    unit: 'calls',
    models,
    costNote: subscription
      ? `Included in your ${account?.plan ?? 'Claude plan'}: no per-token charge.`
      : 'Billed per token to your Anthropic account; Claude Code does not record the cost locally.',
    at: Date.now(),
  };
}

/* ---------- Muse ---------- */

/** Parses a Muse session log: each `model_completed` event is one model call. */
export function parseMuseLog(text: string): UsageEvent[] {
  const events: UsageEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"model_completed"')) continue;
    let r: Record<string, unknown> | undefined;
    try {
      r = obj(JSON.parse(line));
    } catch {
      continue;
    }
    const ev = obj(obj(r?.payload)?.event);
    const usage = obj(ev?.usage);
    if (ev?.kind !== 'model_completed' || !usage) continue;
    events.push({
      // recorded_at is in microseconds.
      at: Math.floor(num(r?.recorded_at) / 1000),
      model: typeof ev.model === 'string' ? ev.model : 'unknown',
      input: num(usage.input_tokens),
      output: num(usage.output_tokens),
      cacheRead: num(usage.cache_read_tokens) || num(usage.cached_tokens),
    });
  }
  return events;
}

export async function museUsage(account: ProviderAccount | undefined, home = os.homedir(), days = USAGE_DAYS): Promise<TokenUsageReport> {
  const since = Date.now() - days * DAY_MS;
  // sessions/YYYY/MM/DD/<id>/session.jsonl
  const files = recentJsonl(path.join(home, '.local', 'share', 'muse', 'sessions'), since, 5);
  return {
    days,
    unit: 'calls',
    models: aggregate(await eventsOf(files, parseMuseLog), since),
    costNote:
      account?.method === 'API key'
        ? 'Billed to your Meta API key; Muse does not record the cost locally.'
        : 'Meta account: no per-token charge.',
    at: Date.now(),
  };
}

/* ---------- OpenCode ---------- */

const SUFFIX: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9 };
const parseAmount = (s: string) => {
  const m = s.replace(/[$,]/g, '').match(/^([\d.]+)\s*([KMB])?$/i);
  return m ? parseFloat(m[1]) * (m[2] ? SUFFIX[m[2].toUpperCase()] : 1) : 0;
};

/** Parses the MODEL USAGE box of `opencode stats --models`. */
export function parseOpencodeStats(stdout: string): ModelTokenUsage[] {
  const models: ModelTokenUsage[] = [];
  let cur: ModelTokenUsage | undefined;
  let inModels = false;
  for (const raw of stripAnsi(stdout).split(/\r?\n/)) {
    const line = raw.replace(/[│┌┐└┘├┤─]/g, ' ').trim();
    if (/^MODEL USAGE$/i.test(line)) {
      inModels = true;
      continue;
    }
    if (!inModels || !line) continue;
    if (/^[A-Z][A-Z &]+$/.test(line)) break; // next box
    const kv = line.match(/^(Messages|Input Tokens|Output Tokens|Cache Read|Cache Write|Cost)\s+(\S+)$/);
    if (kv && cur) {
      const v = parseAmount(kv[2]);
      if (kv[1] === 'Messages') cur.count = v;
      else if (kv[1] === 'Input Tokens') cur.input = v;
      else if (kv[1] === 'Output Tokens') cur.output = v;
      else if (kv[1] === 'Cache Read') cur.cacheRead = v;
      else if (kv[1] === 'Cost') cur.costUsd = v;
    } else if (/^[\w.-]+\/\S+$/.test(line)) {
      cur = { model: line, count: 0, input: 0, output: 0, cacheRead: 0 };
      models.push(cur);
    }
  }
  return models.sort((a, b) => b.input + b.output - (a.input + a.output));
}

export async function opencodeUsage(run: RunFn, days = USAGE_DAYS): Promise<TokenUsageReport | undefined> {
  const { code, stdout } = await run(['stats', '--models', '--days', String(days)], 60_000);
  if (code !== 0) return undefined;
  const models = parseOpencodeStats(stdout);
  return {
    days,
    unit: 'messages',
    models,
    costUsd: totalCost(models),
    costNote: 'Cost at each provider\'s list price; free models cost nothing, API keys are billed by their provider.',
    at: Date.now(),
  };
}

/* ---------- Cline ---------- */

/** Parses `cline history --json`: one entry per session, with its total usage and cost. */
export function parseClineHistory(stdout: string, since: number): ModelTokenUsage[] {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const events: UsageEvent[] = [];
  for (const row of rows) {
    const r = obj(row);
    const meta = obj(r?.metadata);
    const u = obj(meta?.aggregateUsage) ?? obj(meta?.usage);
    if (!r || !u) continue;
    events.push({
      at: Date.parse(String(r.startedAt ?? '')) || 0,
      model: [r.provider, r.model].filter((x) => typeof x === 'string').join(':') || 'unknown',
      input: num(u.inputTokens) + num(u.cacheWriteTokens),
      output: num(u.outputTokens),
      cacheRead: num(u.cacheReadTokens),
      costUsd: num(u.totalCost),
    });
  }
  return aggregate(events, since);
}

export async function clineUsage(run: RunFn, days = USAGE_DAYS): Promise<TokenUsageReport | undefined> {
  const { code, stdout } = await run(['history', '--json', '--limit', '500']);
  if (code !== 0) return undefined;
  const models = parseClineHistory(stdout, Date.now() - days * DAY_MS);
  return {
    days,
    unit: 'sessions',
    models,
    costUsd: totalCost(models),
    costNote: 'Cost as Cline records it: Cline credits or your provider\'s API key; free models cost nothing.',
    at: Date.now(),
  };
}

/** The usage report for one CLI, or undefined when it keeps no per-model record. */
export async function collectUsage(id: AgentId, run: RunFn, account?: ProviderAccount): Promise<TokenUsageReport | undefined> {
  switch (id) {
    case 'claude':
      return claudeUsage(account);
    case 'muse':
      return museUsage(account);
    case 'opencode':
      return opencodeUsage(run);
    case 'cline':
      return clineUsage(run);
    case 'agy':
      return undefined;
  }
}
