import type { AgentId, ProviderAuthState, ProviderModel } from './protocol';

/**
 * The model roster: a few picked models per worker, written into the orchestrator's pool
 * instructions so it can choose `pool spawn <agent>:<model>` without asking anything first.
 *
 * Built only from the provider checks Agent Pool already ran (no extra CLI calls), and capped
 * per agent, so its size in the prompt stays the same however many models a CLI offers.
 * The rest stay one `pool models <agent>` away.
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

/** Higher is better within a band: free first, then reasoning, then context size. */
function score(m: ProviderModel): number {
  return (m.free ? 4 : 0) + (m.reasoning ? 2 : 0) + Math.min(1, (m.context ?? 0) / 1_000_000);
}

export interface RosterPick {
  ref: string;
  band: Band;
  free?: boolean;
  vision?: boolean;
}

/** Up to `cap` models, at most one per band first (strong, balanced, fast), then the next best. */
export function pickModels(agent: AgentId, models: ProviderModel[], cap = ROSTER_CAP): RosterPick[] {
  const usable = models.filter((m) => !SKIP.test(m.id));
  const ranked = usable
    .map((m, i) => ({ m, band: bandOf(m), s: score(m), i }))
    // Stable: equal scores keep the CLI's own order, which is usually its preference.
    .sort((a, b) => b.s - a.s || a.i - b.i);
  const picked: typeof ranked = [];
  for (const band of ['strong', 'balanced', 'fast'] as Band[]) {
    const best = ranked.find((r) => r.band === band);
    if (best && picked.length < cap) picked.push(best);
  }
  for (const r of ranked) if (picked.length < cap && !picked.includes(r)) picked.push(r);
  return picked.map(({ m, band }) => ({ ref: modelRef(agent, m), band, free: m.free, vision: m.vision }));
}

/** Why a worker should not get work right now, if it shouldn't. */
export function unavailableReason(p: ProviderAuthState): string | undefined {
  if (p.status === 'notInstalled') return 'not installed';
  if (p.status === 'signedOut') return 'signed out';
  if (p.status === 'error') return 'status check failed';
  if (p.health.lastLive && !p.health.lastLive.ok) return 'failing its health check';
  const low = p.usage.filter((u) => u.remaining < 0.1);
  if (low.length) return `quota almost used up (${low.map((u) => u.label).join(', ')})`;
  return undefined;
}

const tagOf = (p: RosterPick) =>
  [p.band, p.free === true ? 'free' : p.free === false ? 'paid' : '', p.vision ? 'images' : ''].filter(Boolean).join(',');

/** The roster for the given workers: one entry each, the same size for 5 or 500 models. */
export function buildRoster(workers: AgentId[], providers: ProviderAuthState[], cap = ROSTER_CAP): string {
  const lines: string[] = [];
  for (const id of workers) {
    const p = providers.find((x) => x.id === id);
    if (!p) continue;
    const why = unavailableReason(p);
    if (why) {
      lines.push(`- ${id}: UNAVAILABLE (${why}); do not spawn it.`);
      continue;
    }
    if (p.status === 'checking' && !p.models.length) {
      lines.push(`- ${id}: still being checked; run \`pool models ${id}\` before choosing a model.`);
      continue;
    }
    const picks = pickModels(id, p.models, cap);
    const tier = p.account?.tier ? ` [${p.account.tier} account]` : '';
    if (!picks.length) {
      lines.push(`- ${id}: default model only${tier}`);
      continue;
    }
    const more = p.models.length - picks.length;
    lines.push(
      `- ${id}${tier}: ${picks.map((x) => `${x.ref} (${tagOf(x)})`).join(' | ')}` +
        (more > 0 ? ` (+${more} more: pool models ${id})` : '')
    );
  }
  if (!lines.length) return '';
  return (
    `Models: spawn with \`pool spawn <agent>:<model> "<task>"\`, or plain \`<agent>\` for its default. ` +
    `Pick the cheapest that fits: fast = lookups and routine edits, balanced = normal coding, ` +
    `strong = hard reasoning and architecture. Prefer free models for routine work. ` +
    // One line: some orchestrators get these instructions typed in, where a newline would submit.
    lines.join(' ')
  );
}

/** The full list for `pool models <agent>`, best first, optionally filtered by a word. */
export function listModels(id: AgentId, p: ProviderAuthState | undefined, filter?: string, limit = 40): string {
  if (!p) return `Unknown agent "${id}".`;
  const all = pickModels(id, p.models, Number.MAX_SAFE_INTEGER);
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
  if (hit) return { ok: true, ref: modelRef(id, hit) };
  const near = pickModels(id, p.models).map((x) => `${id}:${x.ref}`).join(', ');
  return { ok: false, error: `Model "${model}" is not available for ${id}. Try one of: ${near}, or run: pool models ${id}` };
}
