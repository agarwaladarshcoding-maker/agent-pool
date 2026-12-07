import { stripAnsi } from '../strip-ansi';
import type { AgentId, ProviderModel } from '../protocol';

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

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
    .filter((l) => l && !/^[{}[\],]+$/.test(l) && !/^[{["]/.test(l))
    .pop();

/** Generic result: exit 0 and an "OK" in the answer. */
export function parsePlainPing(code: number, stdout: string, stderr: string): LiveCheckResult {
  const out = stripAnsi(stdout);
  if (code === 0 && /\bOK\b/.test(out)) {
    // OpenCode names its model on stderr: "> build · model-id".
    const model = stripAnsi(`${stderr}\n${out}`).match(/[·•]\s*([\w./:-]+)\s*$/m)?.[1];
    return { ok: true, model, message: 'Answered a test request.' };
  }
  const json = `${stderr}\n${stdout}`.match(/"message":\s*"([^"]+)"/)?.[1];
  const reason = json ?? lastLine(stderr) ?? lastLine(stdout);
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
