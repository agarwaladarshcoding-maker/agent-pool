import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildAugmentedPath } from '../agents';
import type { RunFn } from './probes';

const STATUS_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export 
const cliEnv = () => ({ ...process.env, PATH: buildAugmentedPath() });

/** Runs a short command: argument array (no shell), time and output limits, stdin closed. */
export function runCli(binary: string): RunFn {
  return (args, timeoutMs = STATUS_TIMEOUT_MS, cwd = os.homedir()) =>
    new Promise((resolve) => {
      const child = cp.execFile(
        binary,
        args,
        { cwd, env: cliEnv(), timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
          resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        }
      );
      // Some CLIs wait for piped input until stdin closes.
      child.stdin?.end();
    });
}

/** An empty folder for live checks, so no CLI loads a project's files or instructions. */
let pingDir: string | undefined;
export function getPingDir(): string {
  if (!pingDir || !fs.existsSync(pingDir)) pingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pool-health-'));
  return pingDir;
}

export function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
