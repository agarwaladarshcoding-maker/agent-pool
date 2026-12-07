/**
 * The host <-> webview message protocol: the only types both sides share.
 * This file must stay dependency-free: it is bundled into the browser webview.
 * Everything the webview sends goes through parseWebviewMessage before the host acts on it.
 */

/* ---------- shared data ---------- */

export const AGENT_IDS = ['claude', 'agy', 'opencode', 'cline', 'muse'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const isAgentId = (v: unknown): v is AgentId =>
  typeof v === 'string' && (AGENT_IDS as readonly string[]).includes(v);

export interface AgentStatus {
  id: AgentId;
  displayName: string;
  installed: boolean;
  version: string | null;
  orchestratorOnly: boolean;
}

export interface AgentPoolSettings {
  /** Ask before deleting a session. */
  confirmDelete: boolean;
  /** Ask before archiving a session. */
  confirmArchive: boolean;
  /** Orchestrator preselected in New Session. Empty means the first installed agent. */
  defaultOrchestrator: AgentId | '';
  /** Workers preselected in New Session. */
  defaultWorkers: AgentId[];
  /** Minutes between automatic provider health checks; 0 turns them off. */
  healthCheckMinutes: HealthCheckMinutes;
  /** Scheduled checks also send each CLI a tiny live request (uses a little quota). */
  healthCheckLive: boolean;
  /** The orchestrator edits files in the open folder without asking; other folders still ask. */
  workspaceAutoEdit: boolean;
  /** Size, in canvas pixels, each CLI's new terminal cards open at (orchestrator, worker or subagent). */
  cardSizes: Record<AgentId, CardSize>;
}

export interface CardSize {
  width: number;
  height: number;
}

export const WORKER_SIZE_LIMITS = { minWidth: 320, maxWidth: 1400, minHeight: 200, maxHeight: 900 } as const;
/** Size a terminal card opens at when no per-CLI size is saved. */
export const DEFAULT_CARD_SIZE = Object.freeze({ width: 560, height: 340 });

/** Keep-awake (macOS caffeinate) state; endsAt is null when off. */
export interface KeepAwakeState {
  endsAt: number | null;
  /** False where caffeinate is not available (not macOS). */
  supported: boolean;
}

/** Longest keep-awake the UI may ask for: 24 hours. */
export const MAX_KEEP_AWAKE_MINUTES = 24 * 60;

export const HEALTH_CHECK_MINUTES = [0, 5, 10, 30, 60] as const;
export type HealthCheckMinutes = (typeof HEALTH_CHECK_MINUTES)[number];

export type AuthStatus =
  | 'checking'
  | 'signedIn'
  | 'ready'
  | 'signedOut'
  | 'unknown'
  | 'notInstalled'
  | 'error';

/** Who the CLI is signed in as. Only display fields: tokens and keys never leave the CLI. */
export interface ProviderAccount {
  name?: string;
  email?: string;
  /** e.g. "Claude Pro", "Subscription active". */
  plan?: string;
  /** e.g. "Claude subscription", "Google account", "API key". */
  method?: string;
  org?: string;
  /** ISO time the sign-in expires. */
  expiresAt?: string;
  /** Whether this account pays for its usage. Unset when the CLI does not say. */
  tier?: 'free' | 'paid';
}

export interface ProviderModel {
  id: string;
  label?: string;
  /** The upstream provider, for CLIs that route to many (OpenCode, Cline). */
  group?: string;
  /** Costs nothing to use. Unset when the CLI does not say. */
  free?: boolean;
  /** Context window in tokens. */
  context?: number;
  reasoning?: boolean;
  /** Accepts images. */
  vision?: boolean;
}

/** One health check result. `live` checks sent the CLI a real request; others only read its sign-in. */
export interface HealthResult {
  at: number;
  ok: boolean;
  live: boolean;
}

export interface ProviderHealth {
  /** A live check is running now. */
  running: boolean;
  /** The last live check: did the CLI answer a real request? */
  lastLive?: HealthResult & { latencyMs: number; model?: string; message: string };
  /** Recent checks, oldest first (at most 12). */
  history: HealthResult[];
  /** When the next scheduled check runs, if one is scheduled. */
  nextAt?: number;
}

export interface ProviderUsage {
  label: string;
  /** 0..1 of the allowance left. */
  remaining: number;
  resetsAt?: string;
}

/** A saved provider credential, for CLIs that hold several (OpenCode, Cline). */
export interface ProviderCredential {
  label: string;
  /** "API key", "OAuth", ... */
  kind: string;
}

export type SignInPhase = 'starting' | 'waiting' | 'verifying' | 'succeeded' | 'failed' | 'cancelled';

/** An in-app sign-in run (after T3 Code's provider auth flows): the CLI runs in a hidden PTY. */
export interface SignInFlow {
  kind: 'signIn' | 'signOut';
  phase: SignInPhase;
  /** PTY id of the CLI's own login, shown inline in the card. */
  terminalId: string;
  /** The sign-in page the CLI printed. */
  url?: string;
  /** A device code the user must confirm in the browser. */
  userCode?: string;
  /** The CLI is waiting for a code pasted back from the browser. */
  needsCode: boolean;
  message: string;
  startedAt: number;
  expiresAt: number;
}

export interface ProviderAuthState {
  id: AgentId;
  displayName: string;
  status: AuthStatus;
  /** Short human text about the status. */
  detail?: string;
  account?: ProviderAccount;
  models: ProviderModel[];
  usage: ProviderUsage[];
  credentials?: ProviderCredential[];
  /** How this CLI authenticates, in a few words. */
  authKind: string;
  signInMethods: { id: string; label: string }[];
  canSignOut: boolean;
  flow?: SignInFlow;
  checkedAt?: number;
  health: ProviderHealth;
  /** Models resting after a quota, rate limit or outage; re-tested on each scheduled check. */
  cooldowns: ModelCooldown[];
  /** Tokens and cost per model, from the CLI's own records. */
  tokenUsage?: TokenUsageReport;
}

export interface ModelTokenUsage {
  model: string;
  /** Model calls (or sessions, see TokenUsageReport.unit). */
  count: number;
  input: number;
  output: number;
  cacheRead: number;
  /** US dollars, when the CLI records a cost. */
  costUsd?: number;
}

export interface TokenUsageReport {
  days: number;
  /** What `count` counts: model calls, messages or sessions. */
  unit: 'calls' | 'messages' | 'sessions';
  /** Most used first. */
  models: ModelTokenUsage[];
  /** Total cost, when the CLI records costs. */
  costUsd?: number;
  /** How to read the cost: billed per use, included in a plan, or not recorded. */
  costNote: string;
  at: number;
}

export interface ModelCooldown {
  /** Model ref, or '' for the CLI's default model. */
  model: string;
  reason: string;
  since: number;
  /** Rests until a re-test passes, or this time at the latest. */
  until: number;
}

export interface PersistedSession {
  id: string;
  title: string;
  titleAutoGenerated: boolean;
  pinned: boolean;
  createdAt: number;
  workspacePath: string;
  workspaceName: string;
  orchestratorId: AgentId;
  allowedWorkers: AgentId[];
  cliSessionId?: string;
  /** Set when archived; archived sessions are hidden from the sidebar and not running. */
  archivedAt?: number;
}

export interface MapNode {
  id: string;
  title: string;
  role: 'orchestrator' | 'worker';
  x: number;
  y: number;
  parentId?: string;
  startedAt: number;
  task?: string;
  /** A subagent the orchestrator CLI started itself (no Agent Pool terminal of its own). */
  native?: boolean;
  /** The CLI this card belongs to (for a native subagent: the CLI that started it). */
  agentId?: AgentId;
}

/* ---------- host -> webview ---------- */

export type ChatSessionEvent =
  | { type: 'node:add'; chatId: string; node: MapNode }
  | { type: 'node:remove'; chatId: string; id: string }
  | { type: 'pty:data'; chatId: string; id: string; data: string }
  | { type: 'pty:exit'; chatId: string; id: string; exitCode: number }
  /**
   * An agent CLI started (running: true) or ended (running: false) inside a terminal that stays
   * open as a shell. Clocks restart from zero at `at` when running, and freeze at `at` when not.
   */
  | { type: 'node:state'; chatId: string; id: string; running: boolean; at: number; exitCode?: number }
  /** A better automatic name for a session (sent only while the user hasn't renamed it). */
  | { type: 'session:title'; chatId: string; title: string }
  | { type: 'session:cliId'; chatId: string; cliSessionId: string };

export type HostToWebview =
  | ChatSessionEvent
  | { type: 'agents:list'; agents: AgentStatus[]; workspaceName: string }
  | { type: 'sessions:hydrated'; sessions: PersistedSession[]; workspaceName: string }
  | { type: 'ui:openNewChat' }
  | { type: 'settings:state'; settings: AgentPoolSettings; defaults: AgentPoolSettings }
  | { type: 'providers:state'; providers: ProviderAuthState[] }
  | { type: 'chat:deleted'; chatId: string }
  | { type: 'chat:archived'; chatId: string; archivedAt?: number }
  | { type: 'keepAwake:state'; state: KeepAwakeState };

/* ---------- webview -> host ---------- */

export type WebviewToHost =
  | { type: 'webview:ready' }
  | { type: 'agents:refresh' }
  | {
      type: 'chat:start';
      chatId: string;
      title: string;
      titleAutoGenerated: boolean;
      pinned: boolean;
      createdAt: number;
      orchestratorId: AgentId;
      allowedWorkers: AgentId[];
      initialPrompt: string;
    }
  | { type: 'chat:resume'; chatId: string }
  | { type: 'chat:rename'; chatId: string; title: string }
  | { type: 'chat:pin'; chatId: string; pinned: boolean }
  | { type: 'chat:delete'; chatId: string }
  | { type: 'chat:archive'; chatId: string; archived: boolean }
  | { type: 'pty:nodeReady'; id: string; cols: number; rows: number }
  | { type: 'pty:write'; id: string; data: string }
  | { type: 'pty:resize'; id: string; cols: number; rows: number }
  | { type: 'settings:get' }
  | { type: 'settings:update'; patch: unknown }
  | { type: 'settings:reset' }
  | { type: 'provider:recheck'; id?: AgentId }
  | { type: 'provider:healthCheck'; id?: AgentId }
  | { type: 'provider:signIn'; id: AgentId; method?: string }
  | { type: 'provider:signOut'; id: AgentId }
  | { type: 'provider:cancel'; id: AgentId }
  | { type: 'provider:submitCode'; id: AgentId; code: string }
  | { type: 'provider:openUrl'; id: AgentId }
  | { type: 'provider:copy'; id: AgentId; what: 'url' | 'code' }
  /** Open an http(s) link clicked in a terminal, in the user's browser. */
  | { type: 'ui:openUrl'; url: string }
  /** The user stopped a worker; the reason (may be empty) is passed back to the orchestrator. */
  | { type: 'worker:cancel'; id: string; reason: string }
  /** Keep the computer awake for `minutes` (replaces any running timer). */
  | { type: 'keepAwake:start'; minutes: number }
  | { type: 'keepAwake:stop' }
  | { type: 'keepAwake:get' };

const MAX_ID = 200;
const MAX_TITLE = 500;
const MAX_PROMPT = 100_000;
const MAX_PTY_WRITE = 1_000_000;

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const id = (v: unknown): v is string => str(v, MAX_ID) && v.length > 0;
const dim = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 10_000;

/**
 * Checks a raw message from the webview against the protocol. Returns a fresh object with only
 * the known fields, or null if the message is malformed, so the host never acts on bad input.
 */
export function parseWebviewMessage(raw: unknown): WebviewToHost | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'webview:ready':
    case 'agents:refresh':
    case 'settings:get':
    case 'settings:reset':
      return { type: m.type };
    case 'chat:start':
      if (!id(m.chatId) || !str(m.title, MAX_TITLE) || !isAgentId(m.orchestratorId)) return null;
      return {
        type: 'chat:start',
        chatId: m.chatId,
        title: m.title,
        titleAutoGenerated: m.titleAutoGenerated === true,
        pinned: m.pinned === true,
        createdAt: Number.isFinite(m.createdAt) ? (m.createdAt as number) : Date.now(),
        orchestratorId: m.orchestratorId,
        allowedWorkers: Array.isArray(m.allowedWorkers) ? [...new Set(m.allowedWorkers.filter(isAgentId))] : [],
        initialPrompt: str(m.initialPrompt, MAX_PROMPT) ? m.initialPrompt : '',
      };
    case 'chat:resume':
    case 'chat:delete':
      return id(m.chatId) ? { type: m.type, chatId: m.chatId } : null;
    case 'chat:rename':
      return id(m.chatId) && str(m.title, MAX_TITLE) && m.title.trim()
        ? { type: 'chat:rename', chatId: m.chatId, title: m.title.trim() }
        : null;
    case 'chat:pin':
      return id(m.chatId) && typeof m.pinned === 'boolean' ? { type: 'chat:pin', chatId: m.chatId, pinned: m.pinned } : null;
    case 'chat:archive':
      return id(m.chatId) && typeof m.archived === 'boolean'
        ? { type: 'chat:archive', chatId: m.chatId, archived: m.archived }
        : null;
    case 'pty:nodeReady':
    case 'pty:resize':
      return id(m.id) && dim(m.cols) && dim(m.rows) ? { type: m.type, id: m.id, cols: m.cols, rows: m.rows } : null;
    case 'pty:write':
      return id(m.id) && str(m.data, MAX_PTY_WRITE) ? { type: 'pty:write', id: m.id, data: m.data } : null;
    case 'settings:update':
      return { type: 'settings:update', patch: m.patch };
    case 'provider:recheck':
    case 'provider:healthCheck':
      if (m.id === undefined) return { type: m.type };
      return isAgentId(m.id) ? { type: m.type, id: m.id } : null;
    case 'provider:signIn':
      return isAgentId(m.id)
        ? { type: 'provider:signIn', id: m.id, method: str(m.method, MAX_ID) ? m.method : undefined }
        : null;
    case 'provider:signOut':
    case 'provider:cancel':
    case 'provider:openUrl':
      return isAgentId(m.id) ? { type: m.type, id: m.id } : null;
    case 'provider:submitCode':
      return isAgentId(m.id) && str(m.code, 4096) && m.code.trim()
        ? { type: 'provider:submitCode', id: m.id, code: m.code.trim() }
        : null;
    case 'ui:openUrl':
      return str(m.url, 4096) && /^https?:\/\//i.test(m.url) ? { type: 'ui:openUrl', url: m.url } : null;
    case 'worker:cancel':
      return id(m.id) && (m.reason === undefined || str(m.reason, 2000))
        ? { type: 'worker:cancel', id: m.id, reason: typeof m.reason === 'string' ? m.reason.trim() : '' }
        : null;
    case 'keepAwake:start':
      return Number.isInteger(m.minutes) && (m.minutes as number) > 0 && (m.minutes as number) <= MAX_KEEP_AWAKE_MINUTES
        ? { type: 'keepAwake:start', minutes: m.minutes as number }
        : null;
    case 'keepAwake:stop':
    case 'keepAwake:get':
      return { type: m.type };
    case 'provider:copy':
      return isAgentId(m.id) && (m.what === 'url' || m.what === 'code')
        ? { type: 'provider:copy', id: m.id, what: m.what }
        : null;
    default:
      return null;
  }
}
