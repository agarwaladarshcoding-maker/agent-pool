import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { InstallResult } from './skill';

export type { InstallResult };

export const AGY_PLUGIN_NAME = 'agent-pool';
const MARKER = 'managed-by: agent-pool';

export const AGY_HOOK_COMMAND =
  '[ -n "$POOL_SOCKET" ] && command -v pool >/dev/null 2>&1 && pool hook; exit 0';

/** Manifest for the Antigravity hook plugin (`plugin.json`). */
export function agyPluginManifest(): string {
  return (
    JSON.stringify(
      {
        name: AGY_PLUGIN_NAME,
        version: '1.0.0',
        description: `Reports Antigravity CLI subagents back to Agent Pool (${MARKER})`,
      },
      null,
      2
    ) + '\n'
  );
}

/** Hooks config for Antigravity (`hooks.json`): PostToolUse + Stop forwarding via `pool hook`. */
export function agyHooksConfig(): string {
  const hook = { type: 'command', command: AGY_HOOK_COMMAND, timeout: 10 };
  return (
    JSON.stringify(
      {
        [AGY_PLUGIN_NAME]: {
          enabled: true,
          PostToolUse: [{ matcher: '*', hooks: [hook] }],
          Stop: [hook],
        },
      },
      null,
      2
    ) + '\n'
  );
}

function readOptional(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

function isOwnedPlugin(pluginText: string | undefined): boolean {
  if (pluginText === undefined) return false;
  try {
    const parsed = JSON.parse(pluginText) as { description?: unknown };
    return typeof parsed?.description === 'string' && parsed.description.includes(MARKER);
  } catch {
    return false;
  }
}

export interface AgyPluginInstallResult {
  dir: string;
  pluginFile: string;
  hooksFile: string;
  result: InstallResult;
}

/**
 * Installs or updates the Antigravity hook plugin in ~/.gemini/config/plugins/agent-pool when
 * ~/.gemini/config exists. Leaves foreign same-named plugins alone. Never throws.
 */
export function installAgyPlugin(home = os.homedir()): AgyPluginInstallResult {
  const configDir = path.join(home, '.gemini', 'config');
  const dir = path.join(configDir, 'plugins', AGY_PLUGIN_NAME);
  const pluginFile = path.join(dir, 'plugin.json');
  const hooksFile = path.join(dir, 'hooks.json');

  try {
    let configExists = false;
    try {
      configExists = fs.statSync(configDir).isDirectory();
    } catch {
      configExists = false;
    }
    if (!configExists) {
      return { dir, pluginFile, hooksFile, result: 'skipped' };
    }

    const wantedPlugin = agyPluginManifest();
    const wantedHooks = agyHooksConfig();
    const currentPlugin = readOptional(pluginFile);
    const currentHooks = readOptional(hooksFile);

    if (currentPlugin === wantedPlugin && currentHooks === wantedHooks) {
      return { dir, pluginFile, hooksFile, result: 'current' };
    }

    const hasExisting = (() => {
      if (currentPlugin !== undefined || currentHooks !== undefined) return true;
      try {
        return fs.readdirSync(dir).length > 0;
      } catch {
        return false;
      }
    })();

    if (hasExisting && !isOwnedPlugin(currentPlugin)) {
      return { dir, pluginFile, hooksFile, result: 'kept' };
    }

    fs.mkdirSync(dir, { recursive: true });
    if (currentPlugin !== wantedPlugin) fs.writeFileSync(pluginFile, wantedPlugin);
    if (currentHooks !== wantedHooks) fs.writeFileSync(hooksFile, wantedHooks);
    return {
      dir,
      pluginFile,
      hooksFile,
      result: currentPlugin === undefined && currentHooks === undefined ? 'installed' : 'updated',
    };
  } catch {
    return { dir, pluginFile, hooksFile, result: 'failed' };
  }
}
