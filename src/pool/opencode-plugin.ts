import * as fs from 'fs';
import * as path from 'path';

/**
 * OpenCode ES-module plugin written into `<pooldir>/opencode/plugin/agent-pool.js` and loaded via
 * `OPENCODE_CONFIG_DIR=<pooldir>/opencode`. Forwards `task` tool subagent start/end events to `pool hook`.
 */
export const OPENCODE_PLUGIN_SOURCE = `import { spawn } from 'child_process';

function str(v) {
  return typeof v === 'string' ? v : '';
}

function sendHook(payload) {
  if (!process.env.POOL_SOCKET) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 2500);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      const child = spawn('pool', ['hook'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        ...(process.platform === 'win32' ? { shell: true } : {}),
      });
      child.on('error', finish);
      child.on('exit', finish);
      child.on('close', finish);
      if (child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(payload));
      } else {
        finish();
      }
    } catch {
      finish();
    }
  });
}

export const AgentPool = async () => ({
  'tool.execute.before': async (input, output) => {
    if (!process.env.POOL_SOCKET || input?.tool !== 'task') return;
    const args = output?.args ?? input?.args ?? {};
    await sendHook({
      hookEventName: 'OpenCodeTaskStart',
      source: 'opencode',
      callID: str(input.callID),
      sessionID: str(input.sessionID),
      description: str(args.description),
      prompt: str(args.prompt),
      subagentType: str(args.subagent_type),
    });
  },
  'tool.execute.after': async (input, output) => {
    if (!process.env.POOL_SOCKET || input?.tool !== 'task') return;
    const args = input?.args ?? output?.args ?? {};
    const childSessionId = str(output?.metadata?.sessionId);
    const payload = {
      hookEventName: 'OpenCodeTaskEnd',
      source: 'opencode',
      callID: str(input.callID),
      sessionID: str(input.sessionID),
      description: str(args.description),
      prompt: str(args.prompt),
      subagentType: str(args.subagent_type),
    };
    if (childSessionId) payload.childSessionId = childSessionId;
    await sendHook(payload);
  },
});
`;

/** Target path for the per-session OpenCode plugin (`<poolDir>/opencode/plugin/agent-pool.js`). */
export function opencodePluginPath(poolDir: string): string {
  return path.join(poolDir, 'opencode', 'plugin', 'agent-pool.js');
}

/** Writes the OpenCode plugin under `<poolDir>/opencode/plugin/agent-pool.js` and returns its path. */
export function writeOpencodePlugin(poolDir: string): string {
  const file = opencodePluginPath(poolDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, OPENCODE_PLUGIN_SOURCE, { mode: 0o600 });
  return file;
}
