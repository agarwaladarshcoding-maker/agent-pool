import type * as vscode from 'vscode';
import { HEALTH_CHECK_MINUTES, isAgentId, type AgentPoolSettings } from './protocol';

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
});

const STORAGE_KEY = 'agentPool.settings.v1';

const validators: { [K in keyof AgentPoolSettings]: (value: unknown) => AgentPoolSettings[K] | undefined } = {
  confirmDelete: (v) => (typeof v === 'boolean' ? v : undefined),
  confirmArchive: (v) => (typeof v === 'boolean' ? v : undefined),
  defaultOrchestrator: (v) => (v === '' || isAgentId(v) ? v : undefined),
  defaultWorkers: (v) => (Array.isArray(v) ? [...new Set(v.filter(isAgentId))] : undefined),
  healthCheckMinutes: (v) => HEALTH_CHECK_MINUTES.find((m) => m === v),
  healthCheckLive: (v) => (typeof v === 'boolean' ? v : undefined),
  workspaceAutoEdit: (v) => (typeof v === 'boolean' ? v : undefined),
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
