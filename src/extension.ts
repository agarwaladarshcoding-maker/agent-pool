import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AGENTS, type AgentId, checkInstalledAgents } from './agents';
import { ChatSession, type ChatSessionEvent } from './chat-session';
import { PtyManager } from './pty-manager';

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
    let session: ChatSession | null = null;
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
          if (session) return;
          const orchId = msg.orchestratorId as AgentId;
          if (!AGENTS[orchId]) return;
          const allowedWorkers = Array.isArray(msg.allowedWorkers)
            ? (msg.allowedWorkers.filter((id: unknown) => typeof id === 'string' && id in AGENTS) as AgentId[])
            : [];

          session = new ChatSession({
            ptyManager,
            orchestratorId: orchId,
            allowedWorkers,
            cwd,
          });
          session.on('ui', (event: ChatSessionEvent) => {
            panel.webview.postMessage(event);
          });
          session.start();
          break;
        }
        case 'pty:nodeReady':
          await session?.onNodeReady(msg.id, msg.cols, msg.rows);
          break;
        case 'pty:write':
          session?.writeToNode(msg.id, msg.data);
          break;
        case 'pty:resize':
          session?.resizeNode(msg.id, msg.cols, msg.rows);
          break;
      }
    });

    panel.onDidDispose(() => {
      session?.dispose();
      session = null;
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
