import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  AGENTS,
  type AgentId,
  buildAugmentedPath,
  checkInstalledAgents,
  resolveAgentBinary,
} from './agents';
import { PtyManager } from './pty-manager';

interface PendingSpawn {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export function activate(context: vscode.ExtensionContext): void {
  const disposable = vscode.commands.registerCommand('agentPool.newChat', () => {
    const webviewRoot = path.join(context.extensionPath, 'out', 'webview');
    const panel = vscode.window.createWebviewPanel(
      'agentPool',
      'Agent Pool',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.file(webviewRoot)],
      }
    );

    const ptyManager = new PtyManager(context.extensionPath);
    const pendingSpawns = new Map<string, PendingSpawn>();
    const spawnedIds = new Set<string>();

    ptyManager.on('data', (id: string, data: string) => {
      panel.webview.postMessage({ type: 'pty:data', id, data });
    });

    ptyManager.on('exit', (id: string, exitCode: number) => {
      panel.webview.postMessage({ type: 'pty:exit', id, exitCode });
    });

    const cwd =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'webview:ready': {
          const agents = await checkInstalledAgents();
          panel.webview.postMessage({ type: 'agents:list', agents });
          break;
        }
        case 'chat:start': {
          const orchId = msg.orchestratorId as AgentId;
          const agent = AGENTS[orchId];
          if (!agent) return;

          const nodeId = 'orchestrator';
          const bin = resolveAgentBinary(agent.binary);
          pendingSpawns.set(nodeId, {
            file: bin,
            args: agent.interactiveArgs(),
            cwd,
            env: {
              PATH: buildAugmentedPath(),
            },
          });

          panel.webview.postMessage({
            type: 'node:add',
            node: {
              id: nodeId,
              title: agent.displayName,
              role: 'orchestrator',
              x: 80,
              y: 80,
            },
          });
          break;
        }
        case 'pty:nodeReady': {
          if (spawnedIds.has(msg.id)) return;
          const spec = pendingSpawns.get(msg.id);
          if (!spec) return;
          pendingSpawns.delete(msg.id);
          spawnedIds.add(msg.id);

          await ptyManager.spawn({
            id: msg.id,
            file: spec.file,
            args: spec.args,
            cwd: spec.cwd,
            env: spec.env,
            cols: msg.cols || 76,
            rows: msg.rows || 18,
          });
          break;
        }
        case 'pty:write':
          ptyManager.write(msg.id, msg.data);
          break;
        case 'pty:resize':
          ptyManager.resize(msg.id, msg.cols, msg.rows);
          break;
      }
    });

    panel.onDidDispose(() => {
      ptyManager.dispose();
    });

    panel.webview.html = getPanelHtml(panel.webview, webviewRoot);
  });

  context.subscriptions.push(disposable);
}

function getPanelHtml(webview: vscode.Webview, webviewRoot: string): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.file(path.join(webviewRoot, 'webview.js')));
  const styleUri = webview.asWebviewUri(vscode.Uri.file(path.join(webviewRoot, 'webview.css')));

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource}; font-src ${webview.cspSource} data:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Agent Pool</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="root"></div>
  <script src="${scriptUri}"></script>
</body>
</html>`;
}

export function deactivate(): void {}
