import type * as vscode from 'vscode';
import {
  AGENT_IDS,
  HEALTH_CHECK_MINUTES,
  WORKER_SIZE_LIMITS,
  isAgentId,
  type AgentId,
  type AgentPoolSettings,
  type CardSize,
} from './protocol';

export type { AgentPoolSettings };

/**
 * User settings, in one typed object with defaults. Updates are partial patches that are
 * validated key by key, so a bad or unknown value from the webview is dropped, never saved.
 * (Pattern adapted from T3 Code's settings schema, MIT.)
 */
export const DEFAULT_SETTINGS: Readonly<AgentPoolSettings> = Object.freeze({
  confirmDelete: false,
  confirmArchive: false,
  defaultOrchestrator: '',
  defaultWorkers: [],
  healthCheckMinutes: 10,
  healthCheckLive: false,
  workspaceAutoEdit: true,
  cardSizes: Object.freeze(
    Object.fromEntries(AGENT_IDS.map((id) => [id, Object.freeze({ width: 560, height: 340 })]))
  ) as Record<AgentId, CardSize>,
});

const intIn = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : undefined;

const STORAGE_KEY = 'agentPool.settings.v1';

const validators: { [K in keyof AgentPoolSettings]: (value: unknown) => AgentPoolSettings[K] | undefined } = {
  confirmDelete: (v) => (typeof v === 'boolean' ? v : undefined),
  confirmArchive: (v) => (typeof v === 'boolean' ? v : undefined),
  defaultOrchestrator: (v) => (v === '' || isAgentId(v) ? v : undefined),
  defaultWorkers: (v) => (Array.isArray(v) ? [...new Set(v.filter(isAgentId))] : undefined),
  healthCheckMinutes: (v) => HEALTH_CHECK_MINUTES.find((m) => m === v),
  healthCheckLive: (v) => (typeof v === 'boolean' ? v : undefined),
  workspaceAutoEdit: (v) => (typeof v === 'boolean' ? v : undefined),
  cardSizes: (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    // A patch may name only some CLIs: the rest keep their defaults.
    const out = { ...DEFAULT_SETTINGS.cardSizes };
    for (const id of AGENT_IDS) {
      const size = (v as Record<string, unknown>)[id];
      if (!size || typeof size !== 'object') continue;
      const width = intIn((size as CardSize).width, WORKER_SIZE_LIMITS.minWidth, WORKER_SIZE_LIMITS.maxWidth);
      const height = intIn((size as CardSize).height, WORKER_SIZE_LIMITS.minHeight, WORKER_SIZE_LIMITS.maxHeight);
      if (width !== undefined && height !== undefined) out[id] = { width, height };
    }
    return out;
  },
};

/** Keeps only known keys with valid values. */
export function validateSettingsPatch(patch: unknown): Partial<AgentPoolSettings> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return {};
  const out: Partial<Record<keyof AgentPoolSettings, unknown>> = {};
  for (const key of Object.keys(validators) as (keyof AgentPoolSettings)[]) {
    if (!(key in patch)) continue;
    const value = validators[key]((patch as Record<string, unknown>)[key]);
    if (value !== undefined) out[key] = value;
  }
  return out as Partial<AgentPoolSettings>;
}

export class SettingsStore {
  constructor(private readonly state: vscode.Memento) {}

  public get(): AgentPoolSettings {
    // Re-validate what is stored, so an old or hand-edited value can't break the UI.
    return { ...DEFAULT_SETTINGS, ...validateSettingsPatch(this.state.get(STORAGE_KEY)) };
  }

  public async update(patch: unknown): Promise<AgentPoolSettings> {
    const next = { ...this.get(), ...validateSettingsPatch(patch) };
    await this.state.update(STORAGE_KEY, next);
    return next;
  }

  public async reset(): Promise<AgentPoolSettings> {
    await this.state.update(STORAGE_KEY, undefined);
    return this.get();
  }
}
