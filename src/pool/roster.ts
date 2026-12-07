import type { AgentId, ProviderAuthState, ProviderModel } from '../protocol';

/**
 * The model pool: a few picked models per worker, served live to the orchestrator by
 * `pool models` (and with `pool skill`), so it can choose `pool spawn <agent>:<model>`.
 *
 * Built only from the provider checks Agent Pool already runs on its schedule (no extra CLI
 * calls), minus models resting after a limit, and capped per agent so its size stays the
 * same however many models a CLI offers. The rest stay one `pool models <agent>` away.
 */

export const ROSTER_CAP = 3;

/** How heavy a model is, guessed from its name and metadata. */
export type Band = 'strong' | 'balanced' | 'fast';

const STRONG = /opus|fable|ultra|xhigh|\bmax\b|-max|wonder|-pro\b|pro-|\bpro\b|-high\b|reasoner|-r1\b|405b|large/i;
const FAST = /haiku|flash|(^|[-_ ])(mini|nano|lite|low|small|fast)\b|spark|\b\d{1,2}b\b/i;

export function bandOf(m: ProviderModel): Band {
  const name = `${m.id} ${m.label ?? ''}`;
  if (FAST.test(name)) return 'fast';
  if (STRONG.test(name)) return 'strong';
  return 'balanced';
}

/** What to type after the colon in `pool spawn <agent>:<model>`. */
export function modelRef(agent: AgentId, m: ProviderModel): string {
  return agent === 'opencode' && m.group ? `${m.group}/${m.id}` : m.id;
}

/** Variants nobody should pick by default. */
const SKIP = /contributor|preview-\d{2}-\d{2}|embedding|tts|audio|image-gen/i;

/** Free when the model says so, else what the account pays (a paid account bills every model). */
export function isFree(m: ProviderModel, tier?: 'free' | 'paid'): boolean | undefined {
  return m.free ?? (tier === 'free' ? true : tier === 'paid' ? false : undefined);
}

const BAND_ORDER: Record<Band, number> = { fast: 0, balanced: 1, strong: 2 };

/** Higher is better within a band: free first, then reasoning, then context size. */
function score(m: ProviderModel, tier?: 'free' | 'paid'): number {
  return (isFree(m, tier) ? 4 : 0) + (m.reasoning ? 2 : 0) + Math.min(1, (m.context ?? 0) / 1_000_000);
}

export interface RosterPick {
  ref: string;
  band: Band;
  free?: boolean;
  vision?: boolean;
}

export interface PickOptions {
  tier?: 'free' | 'paid';
  /** Model refs on cooldown (hit a limit); left out. */
  cooled?: ReadonlySet<string>;
}

/**
 * Up to `cap` models: the best of each band (so a hard task still has a strong option), then
 * the next best. Returned cheapest first: free before paid, then small before large.
 */
export function pickModels(agent: AgentId, models: ProviderModel[], cap = ROSTER_CAP, opts: PickOptions = {}): RosterPick[] {
  const ranked = models
    .filter((m) => !SKIP.test(m.id) && !opts.cooled?.has(modelRef(agent, m)))
    .map((m, i) => ({ m, band: bandOf(m), s: score(m, opts.tier), i }))
    // Stable: equal scores keep the CLI's own order, which is usually its preference.
    .sort((a, b) => b.s - a.s || a.i - b.i);
  const picked: typeof ranked = [];
  for (const band of ['fast', 'balanced', 'strong'] as Band[]) {
    const best = ranked.find((r) => r.band === band);
    if (best && picked.length < cap) picked.push(best);
  }
  for (const r of ranked) if (picked.length < cap && !picked.includes(r)) picked.push(r);
  return picked
    .map(({ m, band }) => ({ ref: modelRef(agent, m), band, free: isFree(m, opts.tier), vision: m.vision }))
    .sort((a, b) => Number(b.free === true) - Number(a.free === true) || BAND_ORDER[a.band] - BAND_ORDER[b.band]);
}

/** Cooldowns still in force (they also end early when a re-test passes). */
const activeCooldowns = (p: ProviderAuthState) => p.cooldowns.filter((c) => c.until > Date.now());
const cooledSet = (p: ProviderAuthState) => new Set(activeCooldowns(p).map((c) => c.model));

/** Why a worker should not get work right now, if it shouldn't. */
export function unavailableReason(p: ProviderAuthState): string | undefined {
  if (p.status === 'notInstalled') return 'not installed';
  if (p.status === 'signedOut') return 'signed out';
  if (p.status === 'error') return 'status check failed';
  if (p.health.lastLive && !p.health.lastLive.ok) return 'failing its health check';
  const low = p.usage.filter((u) => u.remaining < 0.1);
  if (low.length) return `quota almost used up (${low.map((u) => u.label).join(', ')})`;
  const whole = activeCooldowns(p).find((c) => c.model === '');
  if (whole) return `${whole.reason}; re-checked every few minutes`;
  return undefined;
}

const tagOf = (p: RosterPick) =>
  [p.band, p.free === true ? 'free' : p.free === false ? 'paid' : '', p.vision ? 'images' : ''].filter(Boolean).join(',');

/**
 * The live pool for the given workers: one line each, the same size for 5 or 500 models.
 * Agents with free models come first and paid-only agents last; within a line, cheapest first.
 */
export function buildRoster(workers: AgentId[], providers: ProviderAuthState[], cap = ROSTER_CAP): string {
  const rows: { line: string; rank: number }[] = [];
  for (const id of workers) {
    const p = providers.find((x) => x.id === id);
    if (!p) continue;
    const why = unavailableReason(p);
    if (why) {
      rows.push({ line: `- ${id}: UNAVAILABLE (${why}); do not spawn it.`, rank: 3 });
      continue;
    }
    if (p.status === 'checking' && !p.models.length) {
      rows.push({ line: `- ${id}: still being checked; run \`pool models ${id}\` in a minute.`, rank: 2 });
      continue;
    }
    const tier = p.account?.tier;
    const picks = pickModels(id, p.models, cap, { tier, cooled: cooledSet(p) });
    const tag = tier ? ` [${tier} account]` : '';
    if (!picks.length) {
      rows.push({ line: `- ${id}${tag}: default model only`, rank: tier === 'paid' ? 1 : 0 });
      continue;
    }
    const more = p.models.length - picks.length;
    const cooling = activeCooldowns(p).filter((c) => c.model).map((c) => c.model);
    rows.push({
      line:
        `- ${id}${tag}: ${picks.map((x) => `${x.ref} (${tagOf(x)})`).join(' | ')}` +
        (more > 0 ? ` (+${more} more: pool models ${id})` : '') +
        (cooling.length ? ` (resting: ${cooling.join(', ')})` : ''),
      rank: picks.some((x) => x.free) ? 0 : 1,
    });
  }
  // One line: some orchestrators get text typed in, where a newline would submit.
  return rows
    .sort((a, b) => a.rank - b.rank)
    .map((r) => r.line)
    .join(' ');
}

/** The full list for `pool models <agent>`, best first, optionally filtered by a word. */
export function listModels(id: AgentId, p: ProviderAuthState | undefined, filter?: string, limit = 40): string {
  if (!p) return `Unknown agent "${id}".`;
  const all = pickModels(id, p.models, Number.MAX_SAFE_INTEGER, { tier: p.account?.tier, cooled: cooledSet(p) });
  const f = filter?.toLowerCase();
  const hits = f ? all.filter((x) => `${x.ref} ${tagOf(x)}`.toLowerCase().includes(f)) : all;
  if (!hits.length) return `${id}: no models${f ? ` matching "${filter}"` : ' reported'}.`;
  const shown = hits.slice(0, limit).map((x) => `${id}:${x.ref} (${tagOf(x)})`);
  if (hits.length > limit) shown.push(`… ${hits.length - limit} more; narrow it: pool models ${id} <word>`);
  return shown.join('\n');
}

/** Checks a requested model against what the CLI reported. Unknown lists accept anything. */
export function resolveModel(
  id: AgentId,
  p: ProviderAuthState | undefined,
  model: string
): { ok: true; ref: string } | { ok: false; error: string } {
  if (!p || p.models.length === 0) return { ok: true, ref: model };
  const hit = p.models.find((m) => modelRef(id, m) === model) ?? p.models.find((m) => m.id === model);
  const cooled = activeCooldowns(p).find((c) => c.model === (hit ? modelRef(id, hit) : model));
  if (cooled) return { ok: false, error: `${model} is resting (${cooled.reason}). Pick another: ${buildRoster([id], [p])}` };
  if (hit) return { ok: true, ref: modelRef(id, hit) };
  const near = pickModels(id, p.models, ROSTER_CAP, { tier: p.account?.tier, cooled: cooledSet(p) }).map((x) => `${id}:${x.ref}`).join(', ');
  return { ok: false, error: `Model "${model}" is not available for ${id}. Try one of: ${near}, or run: pool models ${id}` };
}

/* ---------- limits ---------- */

const LIMIT_RE =
  /rate.?limit|quota|\b429\b|\b402\b|exhausted|overloaded|over capacity|no capacity|insufficient (credits|balance|funds)|out of credits|usage limit|too many requests|billing|payment required/i;
const OUTAGE_RE =
  /server error|internal error|service unavailable|bad gateway|gateway time-?out|\b50[0234]\b|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network error|fetch failed/i;
const GONE_RE = /model[^\n]{0,60}(not found|unavailable|does not exist|not supported|deprecated)|unknown model|invalid model/i;

/**
 * Reads a failed worker's output for a limit or a missing model, so that model can rest instead
 * of failing again. Long successful output is never read: a worker may discuss rate limits.
 */
export function detectLimit(exitCode: number, output: string): string | undefined {
  const tail = output.slice(-2000);
  if (exitCode === 0 && output.length > 600) return undefined;
  if (GONE_RE.test(tail)) return 'model unavailable';
  if (LIMIT_RE.test(tail)) return 'quota or rate limit';
  // An outage: the CLI failed fast with only an error (a task that failed after real work is longer).
  if (exitCode !== 0 && output.length < 1500 && OUTAGE_RE.test(tail)) return 'server error or outage';
  return undefined;
}
