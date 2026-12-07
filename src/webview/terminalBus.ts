import type { WebviewToHost } from '../protocol';

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToHost): void;
};

export const vscodeApi = acquireVsCodeApi();

export interface TerminalHandlers {
  onData: (data: string) => void;
  onExit: (exitCode: number) => void;
}

const subscribers = new Map<string, TerminalHandlers>();
const pendingData = new Map<string, string[]>();
const pendingExit = new Map<string, number>();

export function subscribeTerminal(id: string, handlers: TerminalHandlers): () => void {
  subscribers.set(id, handlers);

  const buffered = pendingData.get(id);
  if (buffered) {
    pendingData.delete(id);
    for (const chunk of buffered) {
      handlers.onData(chunk);
    }
  }

  const exitCode = pendingExit.get(id);
  if (exitCode !== undefined) {
    pendingExit.delete(id);
    handlers.onExit(exitCode);
  }

  return () => {
    subscribers.delete(id);
  };
}

export function dispatchPtyEvent(msg: { type: string; id?: string; data?: string; exitCode?: number }): void {
  if (!msg.id) return;
  const sub = subscribers.get(msg.id);

  if (msg.type === 'pty:data' && typeof msg.data === 'string') {
    if (sub) {
      sub.onData(msg.data);
    } else {
      const list = pendingData.get(msg.id) ?? [];
      list.push(msg.data);
      pendingData.set(msg.id, list);
    }
  } else if (msg.type === 'pty:exit' && typeof msg.exitCode === 'number') {
    if (sub) {
      sub.onExit(msg.exitCode);
    } else {
      pendingExit.set(msg.id, msg.exitCode);
    }
  }
}

export function clearTerminalBuffer(id: string): void {
  pendingData.delete(id);
  pendingExit.delete(id);
}
