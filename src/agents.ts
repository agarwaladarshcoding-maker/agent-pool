import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { StreamFormat } from './stream-formatter';

export type AgentId = 'claude' | 'agy' | 'opencode';

export interface InteractiveLaunchOptions {
  bootstrapPrompt?: string;
  sessionId?: string;
  resumeSessionId?: string;
}

export interface AgentDefinition {
  id: AgentId;
  displayName: string;
  binary: string;
  versionArgs: string[];
  interactiveArgs: (opts?: InteractiveLaunchOptions) => string[];
  supportsSystemPromptFlag: boolean;
  supportsExplicitSessionId: boolean;
  oneShotFormat: StreamFormat;
  oneShotArgs: (task: string) => string[] | null;
}

export interface AgentStatus {
  id: AgentId;
  displayName: string;
  installed: boolean;
  version: string | null;
  orchestratorOnly: boolean;
}

export const AGENTS: Record<AgentId, AgentDefinition> = {
  claude: {
    id: 'claude',
    displayName: 'Claude Code',
    binary: 'claude',
    versionArgs: ['--version'],
    supportsSystemPromptFlag: true,
    supportsExplicitSessionId: true,
    interactiveArgs: (opts?: InteractiveLaunchOptions) => {
      const args: string[] = [];
      if (opts?.resumeSessionId) {
        args.push('--resume', opts.resumeSessionId);
      } else if (opts?.sessionId) {
        args.push('--session-id', opts.sessionId);
      }
      if (opts?.bootstrapPrompt) {
        args.push('--append-system-prompt', opts.bootstrapPrompt);
      }
      return args;
    },
    oneShotFormat: 'claude-stream',
    oneShotArgs: (task: string) => [
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '-p',
      task,
    ],
  },
  agy: {
    id: 'agy',
    displayName: 'Antigravity CLI',
    binary: 'agy',
    versionArgs: ['--version'],
    supportsSystemPromptFlag: false,
    supportsExplicitSessionId: false,
    interactiveArgs: (opts?: InteractiveLaunchOptions) =>
      opts?.resumeSessionId ? ['--conversation', opts.resumeSessionId] : [],
    oneShotFormat: 'agy-stream',
    oneShotArgs: (task: string) => ['--output-format', 'stream-json', '-p', task],
  },
  opencode: {
    id: 'opencode',
    displayName: 'OpenCode',
    binary: 'opencode',
    versionArgs: ['--version'],
    supportsSystemPromptFlag: false,
    supportsExplicitSessionId: false,
    interactiveArgs: (opts?: InteractiveLaunchOptions) =>
      opts?.resumeSessionId ? ['--session', opts.resumeSessionId] : [],
    oneShotFormat: 'tty',
    oneShotArgs: (task: string) => ['run', '--thinking', task],
  },
};

export const AGENT_LIST: AgentDefinition[] = [
  AGENTS.claude,
  AGENTS.agy,
  AGENTS.opencode,
];

function getDefaultSearchDirs(): string[] {
  const home = os.homedir();
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extraDirs = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.opencode', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return Array.from(new Set([...pathDirs, ...extraDirs]));
}

export function buildAugmentedPath(prependDirs: string[] = []): string {
  const dirs = [...prependDirs, ...getDefaultSearchDirs()];
  return Array.from(new Set(dirs)).join(path.delimiter);
}

export function resolveAgentBinary(binary: string): string {
  for (const dir of getDefaultSearchDirs()) {
    const candidate = path.join(dir, binary);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return binary;
}

export async function checkInstalledAgents(): Promise<AgentStatus[]> {
  return Promise.all(
    AGENT_LIST.map(
      (agent) =>
        new Promise<AgentStatus>((resolve) => {
          const bin = resolveAgentBinary(agent.binary);
          cp.execFile(
            bin,
            agent.versionArgs,
            { timeout: 2500, env: { ...process.env, PATH: buildAugmentedPath() } },
            (err, stdout, stderr) => {
              const out = (stdout || stderr || '').trim().split(/\r?\n/)[0] || '';
              resolve({
                id: agent.id,
                displayName: agent.displayName,
                installed: !err,
                version: !err && out ? out : null,
                orchestratorOnly: agent.oneShotArgs('test') === null,
              });
            }
          );
        })
    )
  );
}

export async function listRecentCliSessionIds(agentId: AgentId, cwd: string): Promise<string[]> {
  const env = { ...process.env, PATH: buildAugmentedPath() };

  if (agentId === 'agy') {
    const bin = resolveAgentBinary('agy');
    return new Promise((resolve) => {
      cp.execFile(
        bin,
        ['conversations', 'list', '--sort', 'age', '--limit', '10'],
        { timeout: 3000, cwd, env },
        (err, stdout) => {
          if (err || !stdout) return resolve([]);
          const ids: string[] = [];
          for (const line of stdout.split(/\r?\n/)) {
            const match = line.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
            if (match) ids.push(match[1]);
          }
          resolve(ids);
        }
      );
    });
  }

  if (agentId === 'opencode') {
    const bin = resolveAgentBinary('opencode');
    return new Promise((resolve) => {
      cp.execFile(
        bin,
        ['session', 'list', '--format', 'json', '-n', '10'],
        { timeout: 3000, cwd, env },
        (err, stdout) => {
          if (err || !stdout) return resolve([]);
          try {
            const parsed = JSON.parse(stdout) as Array<{ id?: string; directory?: string }>;
            if (!Array.isArray(parsed)) return resolve([]);
            const matching = parsed
              .filter((s) => typeof s.id === 'string' && (!s.directory || s.directory === cwd))
              .map((s) => s.id as string);
            resolve(matching);
          } catch {
            resolve([]);
          }
        }
      );
    });
  }

  return [];
}
