import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { StreamFormat } from './session/stream-formatter';

import type { AgentId, AgentStatus } from './protocol';

export type { AgentId, AgentStatus };

export interface InteractiveLaunchOptions {
  bootstrapPrompt?: string;
  /** Path to a file with the bootstrap prompt (avoids putting long text on the command line). */
  bootstrapPromptFile?: string;
  sessionId?: string;
  resumeSessionId?: string;
  /** More folders the CLI may use besides its working folder (the other workspace folders). */
  addDirs?: string[];
  /** Let the CLI edit files inside its workspace without asking; outside it still asks. */
  autoEdit?: boolean;
  /** A shell command that forwards the CLI's hook events to Agent Pool (`pool hook`). */
  hookCommand?: string;
  /** Path to a Claude settings JSON file (avoids putting inline JSON on the command line). */
  settingsFile?: string;
}

/** Claude Code hooks that report its own subagents (Agent tool) so the map can draw them. */
export function claudeHookSettings(command: string): string {
  const handler = [{ type: 'command', command, timeout: 10 }];
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Agent|Task', hooks: handler }],
      SubagentStart: [{ hooks: handler }],
      SubagentStop: [{ hooks: handler }],
    },
  });
}

function addDirArgs(dirs?: string[]): string[] {
  return (dirs ?? []).flatMap((d) => ['--add-dir', d]);
}

export interface AgentDefinition {
  id: AgentId;
  displayName: string;
  binary: string;
  versionArgs: string[];
  interactiveArgs: (opts?: InteractiveLaunchOptions) => string[];
  supportsSystemPromptFlag: boolean;
  supportsExplicitSessionId: boolean;
  /** Matches the foreground process name reported by node-pty while this CLI is active. */
  processPattern: RegExp;
  oneShotFormat: StreamFormat;
  /** Headless run of one task; `model` is a roster ref (see pool/roster.ts). */
  oneShotArgs: (task: string, model?: string) => string[] | null;
}

export const AGENTS: Record<AgentId, AgentDefinition> = {
  claude: {
    id: 'claude',
    displayName: 'Claude Code',
    binary: 'claude',
    versionArgs: ['--version'],
    supportsSystemPromptFlag: true,
    supportsExplicitSessionId: true,
    processPattern: /^(claude|\d+\.\d+\.\d+.*)$/,
    interactiveArgs: (opts?: InteractiveLaunchOptions) => {
      const args: string[] = [];
      if (opts?.resumeSessionId) {
        args.push('--resume', opts.resumeSessionId);
      } else if (opts?.sessionId) {
        args.push('--session-id', opts.sessionId);
      }
      if (opts?.bootstrapPromptFile) {
        args.push('--append-system-prompt-file', opts.bootstrapPromptFile);
      } else if (opts?.bootstrapPrompt) {
        args.push('--append-system-prompt', opts.bootstrapPrompt);
      }
      if (opts?.autoEdit) args.push('--permission-mode', 'acceptEdits');
      if (opts?.settingsFile) {
        args.push('--settings', opts.settingsFile);
      } else if (opts?.hookCommand) {
        args.push('--settings', claudeHookSettings(opts.hookCommand));
      }
      // Last: --add-dir takes every following word as a folder.
      args.push(...addDirArgs(opts?.addDirs));
      return args;
    },
    oneShotFormat: 'claude-stream',
    oneShotArgs: (task: string, model?: string) => [
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      ...(model ? ['--model', model] : []),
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
    processPattern: /^agy$/,
    interactiveArgs: (opts?: InteractiveLaunchOptions) => [
      ...(opts?.resumeSessionId ? ['--conversation', opts.resumeSessionId] : []),
      ...(opts?.autoEdit ? ['--mode', 'accept-edits'] : []),
      ...addDirArgs(opts?.addDirs),
    ],
    oneShotFormat: 'agy-stream',
    oneShotArgs: (task: string, model?: string) => [
      '--output-format',
      'stream-json',
      ...(model ? ['--model', model] : []),
      '-p',
      task,
    ],
  },
  opencode: {
    id: 'opencode',
    displayName: 'OpenCode',
    binary: 'opencode',
    versionArgs: ['--version'],
    supportsSystemPromptFlag: false,
    supportsExplicitSessionId: false,
    processPattern: /^opencode/,
    interactiveArgs: (opts?: InteractiveLaunchOptions) =>
      opts?.resumeSessionId ? ['--session', opts.resumeSessionId] : [],
    oneShotFormat: 'tty',
    oneShotArgs: (task: string, model?: string) => ['run', '--thinking', ...(model ? ['-m', model] : []), task],
  },
  cline: {
    id: 'cline',
    displayName: 'Cline',
    binary: 'cline',
    versionArgs: ['--version'],
    // `-s` replaces Cline's whole system prompt, so the bootstrap is typed in instead.
    supportsSystemPromptFlag: false,
    supportsExplicitSessionId: false,
    processPattern: /^(cline|node)$/,
    interactiveArgs: (opts?: InteractiveLaunchOptions) =>
      opts?.resumeSessionId ? ['--tui', '--id', opts.resumeSessionId] : ['--tui'],
    oneShotFormat: 'tty',
    // Workers run in plan mode: read-only, so auto-approval cannot edit files or run commands.
    // Without auto-approval, Cline refuses every tool when there is no interactive terminal;
    // its default (a bare prompt) is full "yolo" auto-approval, which we never use.
    oneShotArgs: (task: string, model?: string) => [
      '--plan',
      '--auto-approve',
      'true',
      ...(model ? ['-m', model] : []),
      task,
    ],
  },
  muse: {
    id: 'muse',
    displayName: 'Muse Code',
    binary: 'muse',
    versionArgs: ['--version'],
    supportsSystemPromptFlag: false,
    supportsExplicitSessionId: false,
    processPattern: /^muse/,
    interactiveArgs: (opts?: InteractiveLaunchOptions) =>
      opts?.resumeSessionId ? ['resume', opts.resumeSessionId] : [],
    oneShotFormat: 'tty',
    oneShotArgs: (task: string, model?: string) => ['exec', ...(model ? ['--model', model] : []), task],
  },
};

export const AGENT_LIST: AgentDefinition[] = [
  AGENTS.claude,
  AGENTS.agy,
  AGENTS.opencode,
  AGENTS.cline,
  AGENTS.muse,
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

  if (agentId === 'cline') {
    const bin = resolveAgentBinary('cline');
    return new Promise((resolve) => {
      cp.execFile(
        bin,
        ['history', '--json', '--limit', '10'],
        { timeout: 3000, cwd, env, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) return resolve([]);
          try {
            const parsed = JSON.parse(stdout) as Array<{
              sessionId?: string;
              cwd?: string;
              interactive?: boolean;
              isSubagent?: boolean;
            }>;
            if (!Array.isArray(parsed)) return resolve([]);
            resolve(
              parsed
                .filter(
                  (s) =>
                    typeof s.sessionId === 'string' &&
                    s.interactive === true &&
                    !s.isSubagent &&
                    (!s.cwd || s.cwd === cwd)
                )
                .map((s) => s.sessionId as string)
            );
          } catch {
            resolve([]);
          }
        }
      );
    });
  }

  // Muse only lists running sessions, not finished ones, so a Muse chat resumes as a new session.
  return [];
}
