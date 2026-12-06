import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AGENTS, type AgentId, checkInstalledAgents } from './agents';
import { ChatSession, type ChatSessionEvent } from './chat-session';
import { PtyManager } from './pty-manager';

export function activate(context: vscode.ExtensionContext): void {
  let currentPanel: vscode.WebviewPanel | null = null;

  const disposable = vscode.commands.registerCommand('agentPool.newChat', () => {
    if (currentPanel) {
      currentPanel.reveal(vscode.ViewColumn.One);
      currentPanel.webview.postMessage({ type: 'ui:openNewChat' });
      return;
    }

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
    currentPanel = panel;

    const ptyManager = new PtyManager(context.extensionPath);
    const sessions = new Map<string, ChatSession>();
    let chatCounter = 0;
    const cwd =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
    const workspaceName =
      vscode.workspace.workspaceFolders?.[0]?.name || path.basename(cwd);

    const getSessionForNode = (nodeId: string): ChatSession | undefined => {
      const colonIdx = nodeId.indexOf(':');
      if (colonIdx === -1) return undefined;
      return sessions.get(nodeId.slice(0, colonIdx));
    };

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'webview:ready':
        case 'agents:refresh': {
          const agents = await checkInstalledAgents();
          panel.webview.postMessage({
            type: 'agents:list',
            agents,
            workspaceName,
          });
          break;
        }
        case 'chat:start': {
          const orchId = msg.orchestratorId as AgentId;
          if (!AGENTS[orchId]) return;

          const chatId = typeof msg.chatId === 'string' && msg.chatId
            ? msg.chatId
            : `chat-${++chatCounter}`;
          if (sessions.has(chatId)) return;

          const allowedWorkers = Array.isArray(msg.allowedWorkers)
            ? (msg.allowedWorkers.filter(
                (id: unknown) => typeof id === 'string' && id in AGENTS
              ) as AgentId[])
            : [];

          const initialPrompt =
            typeof msg.initialPrompt === 'string' ? msg.initialPrompt : undefined;

          const session = new ChatSession({
            chatId,
            ptyManager,
            orchestratorId: orchId,
            allowedWorkers,
            cwd,
            initialPrompt,
          });
          sessions.set(chatId, session);
          session.on('ui', (event: ChatSessionEvent) => {
            panel.webview.postMessage(event);
          });
          session.start();
          break;
        }
        case 'chat:close': {
          const chatId = msg.chatId as string;
          const session = sessions.get(chatId);
          if (session) {
            sessions.delete(chatId);
            session.dispose();
          }
          break;
        }
        case 'pty:nodeReady':
          await getSessionForNode(msg.id)?.onNodeReady(msg.id, msg.cols, msg.rows);
          break;
        case 'pty:write':
          getSessionForNode(msg.id)?.writeToNode(msg.id, msg.data);
          break;
        case 'pty:resize':
          getSessionForNode(msg.id)?.resizeNode(msg.id, msg.cols, msg.rows);
          break;
      }
    });

    panel.onDidDispose(() => {
      currentPanel = null;
      for (const session of sessions.values()) {
        session.dispose();
      }
      sessions.clear();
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
