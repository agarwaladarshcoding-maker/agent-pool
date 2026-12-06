import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { StreamFormat } from './stream-formatter';

export type AgentId = 'claude' | 'agy' | 'opencode';

export interface AgentDefinition {
  id: AgentId;
  displayName: string;
  binary: string;
  versionArgs: string[];
  interactiveArgs: (bootstrapPrompt?: string) => string[];
  supportsSystemPromptFlag: boolean;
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
    interactiveArgs: (bootstrapPrompt?: string) =>
      bootstrapPrompt ? ['--append-system-prompt', bootstrapPrompt] : [],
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
    interactiveArgs: () => [],
    oneShotFormat: 'agy-stream',
    oneShotArgs: (task: string) => ['--output-format', 'stream-json', '-p', task],
  },
  opencode: {
    id: 'opencode',
    displayName: 'OpenCode',
    binary: 'opencode',
    versionArgs: ['--version'],
    supportsSystemPromptFlag: false,
    interactiveArgs: () => [],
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
