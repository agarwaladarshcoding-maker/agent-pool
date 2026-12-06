import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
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
    const spawnedIds = new Set<string>();

    ptyManager.on('data', (id: string, data: string) => {
      panel.webview.postMessage({ type: 'pty:data', id, data });
    });

    ptyManager.on('exit', (id: string, exitCode: number) => {
      panel.webview.postMessage({ type: 'pty:exit', id, exitCode });
    });

    const cwd =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
    const shell = process.env.SHELL || '/bin/zsh';

    let initialized = false;
    panel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'webview:ready': {
          if (initialized) return;
          initialized = true;
          panel.webview.postMessage({
            type: 'node:add',
            node: { id: 'shell-1', title: 'Shell 1', role: 'orchestrator', x: 60, y: 80 },
          });
          panel.webview.postMessage({
            type: 'node:add',
            node: {
              id: 'shell-2',
              title: 'Shell 2',
              role: 'worker',
              x: 700,
              y: 80,
              parentId: 'shell-1',
            },
          });
          break;
        }
        case 'pty:nodeReady': {
          if (spawnedIds.has(msg.id)) return;
          spawnedIds.add(msg.id);
          await ptyManager.spawn({
            id: msg.id,
            file: shell,
            args: ['-l'],
            cwd,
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
