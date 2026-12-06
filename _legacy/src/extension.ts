import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export function activate(context: vscode.ExtensionContext) {
  console.log('Agent Pool extension activated');

  const disposable = vscode.commands.registerCommand(
    'agent-pool.openPanel',
    async () => {
      const panel = vscode.window.createWebviewPanel(
        'agentPool',
        'Agent Pool',
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [
            vscode.Uri.file(path.join(context.extensionPath, 'out', 'webview')),
          ],
        }
      );

      const webviewDir = path.join(context.extensionPath, 'out', 'webview');

      // Serve index.html
      const indexPath = path.join(webviewDir, 'index.html');
      let html = fs.existsSync(indexPath)
        ? fs.readFileSync(indexPath, 'utf8')
        : `<body><div style="padding:2rem;font-family:sans-serif">Agent Pool webview not built yet. Run <code>npm run build:web</code> then reload the window.</div></body>`;

      // Rewrite asset paths to vscode-resource URIs
      html = rewriteAssets(html, panel.webview, webviewDir);

      panel.webview.html = html;

      panel.webview.onDidReceiveMessage(
        (message) => {
          switch (message.command) {
            case 'alert':
              vscode.window.showInformationMessage(message.text);
              return;
          }
        },
        undefined,
        context.subscriptions
      );
    }
  );

  context.subscriptions.push(disposable);
}

function rewriteAssets(
  html: string,
  webview: vscode.Webview,
  webviewDir: string
): string {
  // Replace src="/assets/..." and href="/assets/..." with webview.asWebviewUri
  return html.replace(/(src|href)="\/(assets\/[^"]+)"/g, (_match, attr, assetPath) => {
    const filePath = path.join(webviewDir, assetPath);
    const uri = vscode.Uri.file(filePath);
    return `${attr}="${webview.asWebviewUri(uri)}"`;
  });
}

export function deactivate() {}
