import Module = require('module');

/** In-memory vscode.Memento. */
export function memento(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    keys: () => [...data.keys()],
    get<T>(key: string, fallback?: T): T | undefined {
      return data.has(key) ? (data.get(key) as T) : fallback;
    },
    async update(key: string, value: unknown) {
      if (value === undefined) data.delete(key);
      else data.set(key, value);
    },
  };
}

/** Lets modules that import 'vscode' load outside VS Code (only what the tests touch). */
export function stubVscode(): void {
  const mod = Module as unknown as { _load: (req: string, ...rest: unknown[]) => unknown };
  const original = mod._load;
  mod._load = function (req: string, ...rest: unknown[]) {
    if (req === 'vscode') return { window: { onDidCloseTerminal: () => ({ dispose() {} }) } };
    return original.call(this, req, ...rest);
  };
}
