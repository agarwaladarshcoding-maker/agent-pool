import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { resolveNodeBinary } from '../pty/pty-manager';

export interface SpawnRequest {
  agent: string;
  task: string;
  parentId: string;
}

export interface SpawnResponse {
  ok: boolean;
  output?: string;
  exitCode?: number;
  error?: string;
}

export type SpawnHandler = (req: SpawnRequest) => Promise<SpawnResponse>;
/** Read-only answers: `pool models [agent] [word]` and `pool skill`. */
export interface InfoHandlers {
  models(agent?: string, filter?: string): string;
  skill(): string;
  /** A hook event from the orchestrator CLI (`pool hook`, JSON on stdin), e.g. a subagent starting. */
  hook?(payload: unknown, parentId: string): void;
}

/** A task is passed as one argument, so this is generous; it only stops runaway input. */
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

export class PoolServer {
  public readonly tempDir: string;
  public readonly socketPath: string;
  private readonly server: net.Server;

  constructor(
    handler: SpawnHandler,
    info: InfoHandlers = { models: () => 'Model lists are not available.', skill: () => '' }
  ) {
    this.tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pool-'));
    this.socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\agent-pool-${process.pid}-${Date.now()}`
        : path.join(this.tempDir, 'pool.sock');

    this.writeShim();

    this.server = net.createServer((conn) => {
      let buffer = '';
      conn.setEncoding('utf8');

      let handled = false;
      conn.on('data', async (chunk: string) => {
        if (handled) return; // one request per connection
        buffer += chunk;
        const nl = buffer.indexOf('\n');
        if (nl === -1) {
          if (buffer.length > MAX_REQUEST_BYTES) conn.destroy();
          return;
        }
        handled = true;

        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);

        let response: SpawnResponse;
        try {
          const parsed = JSON.parse(line) as Partial<SpawnRequest> & { op?: string; filter?: string };
          if (parsed.op === 'models') {
            const agent = parsed.agent ? String(parsed.agent) : undefined;
            response = { ok: true, output: info.models(agent, parsed.filter ? String(parsed.filter) : undefined), exitCode: 0 };
          } else if (parsed.op === 'hook') {
            try {
              info.hook?.((parsed as { payload?: unknown }).payload, String(parsed.parentId ?? ''));
            } catch (err) {
              console.error('[Agent Pool] hook event failed', err);
            }
            response = { ok: true, exitCode: 0 };
          } else if (parsed.op === 'skill') {
            response = { ok: true, output: info.skill(), exitCode: 0 };
          } else if (!parsed.agent || !parsed.task || !parsed.parentId) {
            response = { ok: false, error: 'Invalid spawn request payload.' };
          } else {
            response = await handler({
              agent: String(parsed.agent),
              task: String(parsed.task),
              parentId: String(parsed.parentId),
            });
          }
        } catch (err) {
          response = {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }

        if (!conn.destroyed) {
          conn.end(JSON.stringify(response) + '\n');
        }
      });
    });

    this.server.listen(this.socketPath);
  }

  private writeShim(): void {
    const nodeBin = resolveNodeBinary();
    const shimPath = path.join(this.tempDir, 'pool');

    const shimCode = `#!${nodeBin}
'use strict';
const net = require('net');

const args = process.argv.slice(2);

// \`pool hook\`: a CLI hook passes its event as JSON on stdin. It must never fail or slow the CLI.
if (args[0] === 'hook') {
  const sock = process.env.POOL_SOCKET;
  if (!sock) process.exit(0);
  setTimeout(() => process.exit(0), 3000).unref();
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('error', () => process.exit(0));
  process.stdin.on('data', (c) => { input += c; });
  process.stdin.on('end', () => {
    let payload = null;
    try { payload = JSON.parse(input); } catch { process.exit(0); }
    const c = net.createConnection(sock, () => {
      c.write(JSON.stringify({ op: 'hook', payload, parentId: process.env.POOL_NODE_ID || '' }) + '\\n');
    });
    c.on('data', () => process.exit(0));
    c.on('error', () => process.exit(0));
    c.on('close', () => process.exit(0));
  });
  return;
}
const isModels = args[0] === 'models';
const isSkill = args[0] === 'skill';
const isInfo = isModels || isSkill;
if (!isInfo && (args[0] !== 'spawn' || !args[1] || args.length < 3)) {
  process.stderr.write('Usage: pool spawn <agent>[:<model>] "<task>"\\n       pool models [agent] [word]\\n       pool skill\\n');
  process.exit(1);
}

const agent = args[1];
const task = args.slice(2).join(' ');
const socketPath = process.env.POOL_SOCKET;
const parentId = process.env.POOL_NODE_ID;

if (!socketPath || !parentId) {
  process.stderr.write('Error: POOL_SOCKET or POOL_NODE_ID is not set.\\n');
  process.exit(1);
}

const client = net.createConnection(socketPath, () => {
  const req = isInfo
    ? { op: isSkill ? 'skill' : 'models', agent, filter: task || undefined, parentId }
    : { agent, task, parentId };
  client.write(JSON.stringify(req) + '\\n');
});

let buf = '';
client.setEncoding('utf8');
client.on('data', (chunk) => {
  buf += chunk;
  const nl = buf.indexOf('\\n');
  if (nl === -1) return;
  const line = buf.slice(0, nl);
  try {
    const res = JSON.parse(line);
    if (!res.ok) {
      process.stderr.write('pool spawn error: ' + (res.error || 'unknown error') + '\\n');
      process.exit(1);
    }
    const output = res.output || '';
    const exitCode = typeof res.exitCode === 'number' ? res.exitCode : 0;
    if (output) {
      process.stdout.write(output + '\\n');
    }
    if (!isInfo) process.stdout.write('[worker exit code: ' + exitCode + ']\\n');
    process.exit(exitCode);
  } catch (err) {
    process.stderr.write('pool protocol error: ' + String(err) + '\\n');
    process.exit(1);
  }
});

client.on('error', (err) => {
  process.stderr.write('pool connection error: ' + err.message + '\\n');
  process.exit(1);
});
`;

    fs.writeFileSync(shimPath, shimCode, { mode: 0o755 });
    fs.chmodSync(shimPath, 0o755);

    if (process.platform === 'win32') {
      const cmdPath = path.join(this.tempDir, 'pool.cmd');
      fs.writeFileSync(cmdPath, `@echo off\r\n"${nodeBin}" "${shimPath}" %*\r\n`);
    }
  }

  dispose(): void {
    try {
      this.server.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(this.tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
