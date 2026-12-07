import type * as vscode from 'vscode';

const LEGACY_ACCOUNT_KEYS = ['agentPool.accounts.v1', 'agentPool.accounts.v2'];

/**
 * Earlier builds saved provider API keys (v1 in plain workspaceState, v2 in SecretStorage).
 * Agent Pool no longer stores credentials (each CLI handles its own sign-in), so wipe them.
 * Safe to run on every activation: it does nothing once the keys are gone.
 */
export async function removeLegacyAccounts(context: vscode.ExtensionContext): Promise<void> {
  for (const memento of [context.globalState, context.workspaceState]) {
    for (const key of LEGACY_ACCOUNT_KEYS) {
      const accounts = memento.get<unknown>(key);
      if (accounts === undefined) continue;
      if (Array.isArray(accounts)) {
        for (const acct of accounts) {
          const id = (acct as { id?: unknown } | null)?.id;
          if (typeof id === 'string') await context.secrets.delete(`agentPool.account.${id}`);
        }
      }
      await memento.update(key, undefined);
    }
  }
}
