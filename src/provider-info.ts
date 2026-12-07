import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { stripAnsi } from './strip-ansi';
import type {
  AgentId,
  AuthStatus,
  ProviderAccount,
  ProviderCredential,
  ProviderModel,
  ProviderUsage,
} from './protocol';

/**
 * What each CLI says about its own sign-in, read the way T3 Code's provider drivers do:
 * from the CLI's status/list commands, or the display fields of its own config files.
 * Tokens and keys in those files are never read out, stored or sent anywhere.
 */

export interface ProbeResult {
  status: AuthStatus;
  detail?: string;
  account?: ProviderAccount;
  models?: ProviderModel[];
  usage?: ProviderUsage[];
  credentials?: ProviderCredential[];
}

export type RunFn = (
  args: string[],
  timeoutMs?: number,
  cwd?: string
) => Promise<{ code: number; stdout: string; stderr?: string }>;

const home = () => os.homedir();

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

const titleCase = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/* ---------- Claude Code ---------- */

/** Plan names as T3 Code shows them (ClaudeProvider.claudeSubscriptionLabel). */
export function claudePlanLabel(subscriptionType: string | undefined): string | undefined {
  const n = subscriptionType?.toLowerCase().replace(/[\s_-]+/g, '');
  if (!n) return undefined;
  const map: Record<string, string> = {
    max: 'Max',
    max5: 'Max',
    max20: 'Max 20x',
    pro: 'Pro',
    team: 'Team',
    enterprise: 'Enterprise',
    free: 'Free',
  };
  return `Claude ${map[n] ?? titleCase(subscriptionType!)}`;
}

/** Model aliases Claude Code accepts for --model and /model. */
export const CLAUDE_MODELS: ProviderModel[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
];

/** Parses `claude auth status --json`. */
export function parseClaudeStatus(stdout: string): ProbeResult {
  let s: Record<string, unknown> | undefined;
  try {
    s = obj(JSON.parse(stdout));
  } catch {
    return { status: 'error', detail: 'Could not read `claude auth status`.' };
  }
  if (!s || s.loggedIn !== true) return { status: 'signedOut', detail: 'Not signed in.' };
  const viaSubscription = s.authMethod === 'claude.ai';
  const apiProvider = text(s.apiProvider);
  const method =
    apiProvider && apiProvider !== 'firstParty'
      ? titleCase(apiProvider)
      : viaSubscription
        ? 'Claude subscription'
        : s.authMethod === 'console'
          ? 'Anthropic Console'
          : 'API key';
  const email = text(s.email);
  const org = text(s.orgName);
  const plan = text(s.subscriptionType) ?? text(s.planTier);
  return {
    status: 'signedIn',
    account: {
      email,
      // "x@y's Organization" only repeats the email.
      org: org && email && org.startsWith(email) ? undefined : org,
      plan: claudePlanLabel(plan),
      method,
      expiresAt: text(s.loginExpiresAt),
      // Subscriptions other than Free, the Console and cloud providers are all billed.
      tier: viaSubscription ? (plan ? (/^free$/i.test(plan) ? 'free' : 'paid') : undefined) : 'paid',
    },
    models: CLAUDE_MODELS,
  };
}

export async function probeClaude(run: RunFn): Promise<ProbeResult> {
  const { code, stdout } = await run(['auth', 'status', '--json']);
  if (code !== 0 && !stdout.trim()) return { status: 'signedOut', detail: 'Not signed in.' };
  return parseClaudeStatus(stdout);
}

/* ---------- Antigravity ---------- */

/** Parses `agy usage --json`: quota buckets per model group. */
export function parseAgyUsage(stdout: string): ProviderUsage[] | undefined {
  let root: Record<string, unknown> | undefined;
  try {
    root = obj(JSON.parse(stdout));
  } catch {
    return undefined;
  }
  if (!root || root.status !== 'SUCCESS') return undefined;
  const groups = obj(obj(root.command)?.data)?.groups;
  const usage: ProviderUsage[] = [];
  if (Array.isArray(groups)) {
    for (const g of groups) {
      const group = obj(g);
      if (!group || !Array.isArray(group.buckets)) continue;
      for (const b of group.buckets) {
        const bucket = obj(b);
        const remaining = bucket?.remaining_fraction;
        if (!bucket || typeof remaining !== 'number') continue;
        usage.push({
          label: [text(group.name), text(bucket.name)?.replace(/\s*Remaining$/i, '')].filter(Boolean).join(' · '),
          remaining: Math.max(0, Math.min(1, remaining)),
          resetsAt: text(bucket.reset_time),
        });
      }
    }
  }
  return usage;
}

/** Parses `agy models`: one "id<TAB>Display name" per line. */
export function parseAgyModels(stdout: string): ProviderModel[] {
  const models: ProviderModel[] = [];
  for (const line of stripAnsi(stdout).split(/\r?\n/)) {
    const [id, label] = line.split('\t').map((s) => s.trim());
    if (id && label && /^[\w.:-]+$/.test(id)) models.push({ id, label });
  }
  return models;
}

export async function probeAgy(run: RunFn): Promise<ProbeResult> {
  const { code, stdout } = await run(['usage', '--json']);
  const usage = code === 0 ? parseAgyUsage(stdout) : undefined;
  if (!usage) {
    const reason = stripAnsi(stdout).split(/\r?\n/).find((l) => l.trim())?.trim();
    return /sign|log ?in|auth|credential/i.test(reason ?? '') || code !== 0
      ? { status: 'signedOut', detail: reason ? reason.slice(0, 200) : 'Not signed in.' }
      : { status: 'unknown', detail: 'Could not read `agy usage`.' };
  }
  const models = parseAgyModels((await run(['models'])).stdout);
  // agy signs in with the Google account the Gemini tools share.
  const email = text(obj(readJson(path.join(home(), '.gemini', 'google_accounts.json')))?.active);
  return { status: 'signedIn', account: { email, method: 'Google account' }, usage, models };
}

/* ---------- OpenCode ---------- */

/**
 * Parses `opencode auth list`. OpenCode has no account of its own: it keeps one credential
 * (an API key or an OAuth login) per model provider, and its free models need none.
 */
export function parseOpencodeAuthList(stdout: string): ProviderCredential[] {
  const creds: ProviderCredential[] = [];
  for (const raw of stripAnsi(stdout).split(/\r?\n/)) {
    const m = raw.match(/^[●•]\s+(.+?)\s+(api|oauth|wellknown|env)\s*$/i);
    if (m) {
      const kind = m[2].toLowerCase();
      creds.push({ label: m[1].trim(), kind: kind === 'api' ? 'API key' : kind === 'oauth' ? 'OAuth' : titleCase(kind) });
    }
  }
  return creds;
}

/** Parses `opencode models`: "provider/model" per line. */
export function parseProviderSlashModels(stdout: string): ProviderModel[] {
  const models: ProviderModel[] = [];
  for (const line of stripAnsi(stdout).split(/\r?\n/)) {
    const m = line.trim().match(/^([\w.-]+)\/(\S+)$/);
    if (m) models.push({ id: m[2], group: m[1] });
  }
  return models;
}

/**
 * Parses `opencode models --verbose`: a "provider/model" line, then that model's JSON
 * (models.dev metadata: cost per million tokens, context limit, capabilities).
 */
export function parseOpencodeVerboseModels(stdout: string): ProviderModel[] {
  const models: ProviderModel[] = [];
  const lines = stripAnsi(stdout).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].trim().match(/^([\w.-]+)\/(\S+)$/);
    if (!head || lines[i + 1]?.trim() !== '{') continue;
    let end = i + 1;
    while (end < lines.length && lines[end] !== '}') end++;
    let meta: Record<string, unknown> | undefined;
    try {
      meta = obj(JSON.parse(lines.slice(i + 1, end + 1).join('\n')));
    } catch {
      meta = undefined;
    }
    const cost = obj(meta?.cost);
    const caps = obj(meta?.capabilities);
    const context = obj(meta?.limit)?.context;
    models.push({
      id: head[2],
      group: head[1],
      label: text(meta?.name),
      free: cost ? cost.input === 0 && cost.output === 0 : undefined,
      context: typeof context === 'number' && context > 0 ? context : undefined,
      reasoning: typeof caps?.reasoning === 'boolean' ? caps.reasoning : undefined,
      vision: typeof obj(caps?.input)?.image === 'boolean' ? (obj(caps?.input)?.image as boolean) : undefined,
    });
    i = end;
  }
  return models;
}

export async function probeOpencode(run: RunFn): Promise<ProbeResult> {
  const list = await run(['auth', 'list']);
  if (list.code !== 0) return { status: 'error', detail: 'Could not read `opencode auth list`.' };
  const credentials = parseOpencodeAuthList(list.stdout);
  let models = parseOpencodeVerboseModels((await run(['models', '--verbose'], 45_000)).stdout);
  if (models.length === 0) models = parseProviderSlashModels((await run(['models'], 45_000)).stdout);
  const free = models.filter((m) => m.free).length;
  const paid = models.filter((m) => m.free === false).length;
  const split = free || paid ? ` ${free} free and ${paid} paid models.` : '';
  return {
    status: credentials.length > 0 ? 'signedIn' : 'ready',
    detail:
      (credentials.length > 0
        ? `${credentials.length} provider credential${credentials.length === 1 ? '' : 's'}.`
        : 'Free OpenCode models work without signing in. Add a provider to use your own keys or plan.') + split,
    // Free models need no account; saved keys bill their provider per use.
    account: { tier: paid > 0 && credentials.length > 0 ? 'paid' : 'free', method: 'Per-provider credentials' },
    credentials,
    models,
  };
}

/* ---------- Cline ---------- */

/** OpenRouter-style ids mark free models: "openrouter/free", "vendor/model:free". */
export const isFreeModelId = (id: string): boolean => /(^|[/:-])free$/i.test(id);

/** Reads the display fields of ~/.cline/data/settings/providers.json. */
export function parseClineProviders(raw: unknown): ProbeResult {
  const root = obj(raw);
  const providers = obj(root?.providers);
  if (!root || !providers || Object.keys(providers).length === 0) {
    return { status: 'signedOut', detail: 'No provider configured.' };
  }
  const credentials: ProviderCredential[] = [];
  const models: ProviderModel[] = [];
  for (const [id, entry] of Object.entries(providers)) {
    const settings = obj(obj(entry)?.settings);
    const auth = obj(settings?.auth);
    const hasOauth = Boolean(text(auth?.accessToken) || text(auth?.refreshToken));
    const hasKey = Boolean(text(settings?.apiKey) || text(auth?.apiKey));
    if (hasOauth || hasKey) credentials.push({ label: id === 'cline' ? 'Cline' : titleCase(id), kind: hasOauth ? 'OAuth' : 'API key' });
    const model = text(settings?.model);
    if (model) models.push({ id: model, group: id, free: isFreeModelId(model) });
  }
  if (credentials.length === 0) return { status: 'signedOut', detail: 'No provider signed in.' };
  const active = text(root.lastUsedProvider) ?? Object.keys(providers)[0];
  const activeSettings = obj(obj(providers[active])?.settings);
  const user = obj(obj(obj(activeSettings?.auth)?.metadata)?.userInfo);
  const name = text(user?.name) ?? ([text(user?.firstName), text(user?.lastName)].filter(Boolean).join(' ') || undefined);
  return {
    status: 'signedIn',
    account: {
      name,
      email: text(user?.email),
      method: active === 'cline' ? 'Cline account' : `${titleCase(active)} provider`,
      tier: models.length && models.every((m) => m.free) ? 'free' : models.length ? 'paid' : undefined,
    },
    credentials,
    models,
  };
}

export async function probeCline(): Promise<ProbeResult> {
  const file = path.join(home(), '.cline', 'data', 'settings', 'providers.json');
  if (!fs.existsSync(file)) return { status: 'signedOut', detail: 'No provider configured.' };
  return parseClineProviders(readJson(file));
}

/* ---------- Muse Code ---------- */

/** Reads the display fields of ~/.config/muse/auth.json (the token itself is in the keychain). */
export function parseMuseAuth(raw: unknown, envKey: boolean): ProbeResult {
  const meta = obj(obj(obj(raw)?.providers)?.meta);
  if (!meta) {
    return envKey
      ? { status: 'signedIn', account: { method: 'META_API_KEY (environment)' } }
      : { status: 'signedOut', detail: 'Not signed in.' };
  }
  const mechanism = text(meta.mechanism);
  return {
    status: 'signedIn',
    account: {
      name: text(meta.user_full_name),
      email: text(meta.user_email),
      method: mechanism === 'oauth' ? 'Meta account' : mechanism === 'api_key' ? 'API key' : mechanism,
      plan: meta.subs_active === true ? 'Subscription active' : meta.subs_active === false ? 'No subscription' : undefined,
      tier: meta.subs_active === true ? 'paid' : meta.subs_active === false ? 'free' : undefined,
    },
    detail: envKey ? 'META_API_KEY is set and takes priority over this login.' : undefined,
  };
}

/** Reads Muse's cached model catalog. */
export function parseMuseCatalog(raw: unknown): ProviderModel[] {
  const rows = obj(raw)?.rows;
  if (!Array.isArray(rows)) return [];
  const models: ProviderModel[] = [];
  for (const r of rows) {
    const row = obj(r);
    const id = text(row?.model_id);
    if (!row || !id || (row.visibility !== undefined && row.visibility !== 'visible')) continue;
    models.push({ id, label: text(row.display_label) });
  }
  return models;
}

export async function probeMuse(run: RunFn): Promise<ProbeResult> {
  const result = parseMuseAuth(
    readJson(path.join(home(), '.config', 'muse', 'auth.json')),
    Boolean(process.env.META_API_KEY)
  );
  if (result.status !== 'signedIn') return result;
  const catalogDir = path.join(home(), '.local', 'share', 'muse', 'model-catalog');
  const models: ProviderModel[] = [];
  try {
    for (const f of fs.readdirSync(catalogDir)) {
      if (f.endsWith('.json')) models.push(...parseMuseCatalog(readJson(path.join(catalogDir, f))));
    }
  } catch {
    // no catalog yet: Muse writes it on first run
  }
  const usage = await run(['usage', '--json']);
  try {
    const u = obj(JSON.parse(usage.stdout));
    if (u && u.allowance === null && text(u.reason) === 'no_allowance' && result.account) {
      result.account.plan = result.account.plan ?? 'No subscription allowance';
      result.account.tier = result.account.tier ?? 'free';
    }
  } catch {
    // older Muse without --json
  }
  return { ...result, models: [...new Map(models.map((m) => [m.id, m])).values()] };
}

export const PROBES: Record<AgentId, (run: RunFn) => Promise<ProbeResult>> = {
  claude: probeClaude,
  agy: probeAgy,
  opencode: probeOpencode,
  cline: () => probeCline(),
  muse: probeMuse,
};

/* ---------- live health checks ---------- */

export const PING_PROMPT = 'Reply with exactly: OK';

export interface LiveCheckResult {
  ok: boolean;
  model?: string;
  message: string;
}

/**
 * A live check sends each CLI one tiny request through its normal headless mode, so it proves
 * the whole path works: binary, sign-in, network and model. Each picks the cheapest setup the
 * CLI allows (Claude: Haiku with no tools, MCP or settings, about 1k tokens).
 */
export interface LiveCheck {
  /** `model` re-tests one model; without it the cheapest one is used. */
  args(models: ProviderModel[], model?: string): string[];
  parse(code: number, stdout: string, stderr: string): LiveCheckResult;
}

const lastLine = (s: string) =>
  stripAnsi(s)
    .split(/\r?\n/)
    .map((l) => l.trim())
    // Skip JSON framing; prefer a real message line ("message": "…" counts).
    .filter((l) => l && !/^[{}[\],]+$/.test(l) && !/^[{[]/.test(l))
    .map((l) => l.match(/^"message":\s*"(.*)",?$/)?.[1] ?? l)
    .pop();

/** Generic result: exit 0 and an "OK" in the answer. */
export function parsePlainPing(code: number, stdout: string, stderr: string): LiveCheckResult {
  const out = stripAnsi(stdout);
  if (code === 0 && /\bOK\b/.test(out)) {
    // OpenCode names its model on stderr: "> build · model-id".
    const model = stripAnsi(`${stderr}\n${out}`).match(/[·•]\s*([\w./:-]+)\s*$/m)?.[1];
    return { ok: true, model, message: 'Answered a test request.' };
  }
  const reason = lastLine(stderr) ?? lastLine(stdout);
  return { ok: false, message: (reason ?? (code === 0 ? 'No answer.' : `Exited with code ${code}.`)).slice(0, 240) };
}

export function parseClaudePing(code: number, stdout: string, stderr: string): LiveCheckResult {
  let r: Record<string, unknown> | undefined;
  try {
    r = obj(JSON.parse(stdout));
  } catch {
    return parsePlainPing(code, stdout, stderr);
  }
  const model = Object.keys(obj(r?.modelUsage) ?? {})[0];
  if (r && r.is_error !== true && /\bOK\b/.test(String(r.result ?? ''))) {
    return { ok: true, model, message: 'Answered a test request.' };
  }
  return { ok: false, model, message: (text(r?.result) ?? text(r?.subtype) ?? `Exited with code ${code}.`).slice(0, 240) };
}

export function parseAgyPing(code: number, stdout: string, stderr: string): LiveCheckResult {
  let r: Record<string, unknown> | undefined;
  try {
    r = obj(JSON.parse(stdout));
  } catch {
    return parsePlainPing(code, stdout, stderr);
  }
  if (r?.status === 'SUCCESS' && /\bOK\b/.test(String(r.response ?? ''))) {
    return { ok: true, message: 'Answered a test request.' };
  }
  return { ok: false, message: (text(r?.response) ?? text(r?.status) ?? `Exited with code ${code}.`).slice(0, 240) };
}

export const LIVE_CHECKS: Record<AgentId, LiveCheck> = {
  claude: {
    args: (_models, model) => [
      '-p', PING_PROMPT, '--model', model ?? 'haiku', '--output-format', 'json', '--max-turns', '1',
      '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--system-prompt', 'Answer briefly.',
    ],
    parse: parseClaudePing,
  },
  agy: {
    // The lowest effort of the first model family keeps the quota cost small.
    args: (models, model) => {
      const low = model ?? models.find((m) => /-low$/.test(m.id))?.id;
      return ['-p', PING_PROMPT, '--output-format', 'json', '--print-timeout', '90s', ...(low ? ['--model', low] : [])];
    },
    parse: parseAgyPing,
  },
  opencode: { args: (_m, model) => ['run', ...(model ? ['-m', model] : []), PING_PROMPT], parse: parsePlainPing },
  // Plan mode is read-only; auto-approve only stops it waiting for a terminal.
  cline: {
    args: (_m, model) => ['--plan', '--auto-approve', 'true', ...(model ? ['-m', model] : []), PING_PROMPT],
    parse: parsePlainPing,
  },
  muse: { args: (_m, model) => ['exec', ...(model ? ['--model', model] : []), PING_PROMPT], parse: parsePlainPing },
};
