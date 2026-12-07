import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AGENTS, checkInstalledAgents } from './agents';
import { ChatSession, type ChatSessionEvent } from './session/chat-session';
import { parseWebviewMessage, type HostToWebview } from './protocol';
import { PtyManager } from './pty/pty-manager';
import { SessionStore, type PersistedSession } from './session/session-store';
import { removeLegacyAccounts } from './legacy-cleanup';
import { ProviderAuthService } from './providers/service';
import { DEFAULT_SETTINGS, SettingsStore } from './settings';
import { installSkill } from './pool/skill';

export function activate(context: vscode.ExtensionContext): void {
  let currentPanel: vscode.WebviewPanel | null = null;
  const sessionStore = new SessionStore(context.workspaceState);
  const settingsStore = new SettingsStore(context.globalState);
  // The pool-dispatch skill goes into each CLI's skills folder once, not into every session.
  for (const r of installSkill()) {
    if (r.result !== 'current' && r.result !== 'skipped') console.log(`[Agent Pool] pool-dispatch skill ${r.result}: ${r.file}`);
  }
  removeLegacyAccounts(context).catch((err) => {
    console.error('[Agent Pool] failed to remove legacy accounts', err);
  });

  const webviewRoot = path.join(context.extensionPath, 'out', 'webview');
  const panelOptions: vscode.WebviewPanelOptions & vscode.WebviewOptions = {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.file(webviewRoot)],
  };

  const disposable = vscode.commands.registerCommand('agentPool.newChat', () => {
    if (currentPanel) {
      currentPanel.reveal(vscode.ViewColumn.One);
      void currentPanel.webview.postMessage({ type: 'ui:openNewChat' } satisfies HostToWebview);
      return;
    }
    setupPanel(vscode.window.createWebviewPanel('agentPool', 'Agent Pool', vscode.ViewColumn.One, panelOptions));
  });

  // Activity bar entry: an empty view whose welcome content holds the Open / New Chat buttons.
  context.subscriptions.push(
    vscode.commands.registerCommand('agentPool.open', () => {
      if (currentPanel) currentPanel.reveal(vscode.ViewColumn.One);
      else setupPanel(vscode.window.createWebviewPanel('agentPool', 'Agent Pool', vscode.ViewColumn.One, panelOptions));
    }),
    vscode.window.registerTreeDataProvider('agentPool.home', { getTreeItem: (item: vscode.TreeItem) => item, getChildren: () => [] })
  );

  // After a reload VS Code restores the Agent Pool tab empty unless we fill it again.
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer('agentPool', {
      async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
        if (currentPanel) {
          panel.dispose();
          currentPanel.reveal();
          return;
        }
        panel.webview.options = panelOptions;
        setupPanel(panel);
      },
    })
  );

  function setupPanel(panel: vscode.WebviewPanel): void {
    currentPanel = panel;
    const post = (message: HostToWebview): Thenable<boolean> => panel.webview.postMessage(message);

    const ptyManager = new PtyManager(context.extensionPath);
    const sessions = new Map<string, ChatSession>();
    const cwd =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
    const workspaceName =
      vscode.workspace.workspaceFolders?.[0]?.name || path.basename(cwd);

    const getSessionForNode = (nodeId: string): ChatSession | undefined => {
      const colonIdx = nodeId.indexOf(':');
      if (colonIdx === -1) return undefined;
      return sessions.get(nodeId.slice(0, colonIdx));
    };

    const wireSessionEvents = (session: ChatSession) => {
      session.on('ui', async (event: ChatSessionEvent) => {
        if (event.type === 'session:cliId') {
          await sessionStore.update(event.chatId, {
            cliSessionId: event.cliSessionId,
          });
        }
        post(event);
      });
    };

    /** Stops a live session. Never throws, so callers can always go on to update the store. */
    const stopSession = (chatId: string) => {
      const session = sessions.get(chatId);
      if (!session) return;
      sessions.delete(chatId);
      try {
        session.dispose();
      } catch (err) {
        console.error(`[Agent Pool] failed to stop session ${chatId}`, err);
      }
    };

    const providerAuth = new ProviderAuthService(ptyManager, (msg) => void post(msg));

    const postSettings = (settings = settingsStore.get()) => {
      providerAuth.setSchedule(settings.healthCheckMinutes, settings.healthCheckLive);
      return post({ type: 'settings:state', settings, defaults: DEFAULT_SETTINGS });
    };

    /** Host-side modal confirm (window.confirm does not work in webviews). */
    const confirmAction = async (chatId: string, verb: 'Delete' | 'Archive'): Promise<boolean> => {
      const title = sessionStore.getById(chatId)?.title ?? 'this session';
      const detail =
        verb === 'Delete'
          ? 'The session is stopped and removed from this folder. This cannot be undone.'
          : 'The session is stopped and moved to Settings → Archived.';
      const choice = await vscode.window.showWarningMessage(
        `${verb} "${title}"?`,
        { modal: true, detail },
        verb
      );
      return choice === verb;
    };

    panel.webview.onDidReceiveMessage(async (raw: unknown) => {
      const msg = parseWebviewMessage(raw);
      if (!msg) {
        console.warn('[Agent Pool] dropped malformed webview message', (raw as { type?: unknown })?.type);
        return;
      }
      switch (msg.type) {
        case 'webview:ready': {
          postSettings();
          post({ type: 'providers:state', providers: providerAuth.list() });
          void providerAuth.probeAll();
          const saved = sessionStore.listForWorkspace(cwd);
          post({
            type: 'sessions:hydrated',
            sessions: saved,
            workspaceName,
          });
          const agents = await checkInstalledAgents();
          post({
            type: 'agents:list',
            agents,
            workspaceName,
          });
          break;
        }
        case 'provider:recheck':
          if (msg.id) void providerAuth.probe(msg.id);
          else void providerAuth.probeAll();
          break;
        case 'provider:healthCheck':
          void providerAuth.healthCheck(msg.id);
          break;
        case 'provider:signIn':
          providerAuth.signIn(msg.id, msg.method);
          break;
        case 'provider:signOut':
          await providerAuth.signOut(msg.id);
          break;
        case 'provider:cancel':
          providerAuth.cancel(msg.id);
          break;
        case 'provider:submitCode':
          providerAuth.submitCode(msg.id, msg.code);
          break;
        case 'provider:openUrl':
          await providerAuth.openUrl(msg.id);
          break;
        case 'provider:copy':
          await providerAuth.copy(msg.id, msg.what);
          break;
        case 'settings:get':
          postSettings();
          break;
        case 'settings:update':
          postSettings(await settingsStore.update(msg.patch));
          break;
        case 'settings:reset':
          postSettings(await settingsStore.reset());
          break;
        case 'agents:refresh': {
          const agents = await checkInstalledAgents();
          post({
            type: 'agents:list',
            agents,
            workspaceName,
          });
          break;
        }
        case 'chat:start': {
          const { chatId, orchestratorId, allowedWorkers } = msg;
          if (sessions.has(chatId) || sessionStore.getById(chatId)) break;
          const title = msg.title.trim() || `${AGENTS[orchestratorId].displayName} session`;

          const session = new ChatSession({
            chatId,
            ptyManager,
            providers: () => providerAuth.list(),
            onWorkerExit: (agent, model, code, output) => providerAuth.reportWorkerExit(agent, model, code, output),
            orchestratorId,
            allowedWorkers,
            cwd,
            initialPrompt: msg.initialPrompt || undefined,
          });
          sessions.set(chatId, session);

          const record: PersistedSession = {
            id: chatId,
            title,
            titleAutoGenerated: msg.titleAutoGenerated,
            pinned: msg.pinned,
            createdAt: msg.createdAt,
            workspacePath: cwd,
            workspaceName,
            orchestratorId,
            allowedWorkers,
            cliSessionId: session.cliSessionId,
          };
          await sessionStore.upsert(record);

          wireSessionEvents(session);
          session.start();
          break;
        }
        case 'chat:resume': {
          const { chatId } = msg;
          if (sessions.has(chatId)) break;
          const saved = sessionStore.getById(chatId);
          if (!saved || saved.archivedAt || !AGENTS[saved.orchestratorId]) break;

          const session = new ChatSession({
            chatId: saved.id,
            ptyManager,
            providers: () => providerAuth.list(),
            onWorkerExit: (agent, model, code, output) => providerAuth.reportWorkerExit(agent, model, code, output),
            orchestratorId: saved.orchestratorId,
            allowedWorkers: saved.allowedWorkers,
            cwd: saved.workspacePath || cwd,
            cliSessionId: saved.cliSessionId,
            isResume: Boolean(saved.cliSessionId),
          });
          sessions.set(chatId, session);
          wireSessionEvents(session);
          session.start();
          break;
        }
        case 'chat:rename': {
          await sessionStore.update(msg.chatId, { title: msg.title, titleAutoGenerated: false });
          break;
        }
        case 'chat:pin': {
          await sessionStore.update(msg.chatId, { pinned: msg.pinned });
          break;
        }
        case 'chat:delete': {
          const { chatId } = msg;
          if (settingsStore.get().confirmDelete && !(await confirmAction(chatId, 'Delete'))) break;
          stopSession(chatId);
          await sessionStore.remove(chatId);
          post({ type: 'chat:deleted', chatId });
          break;
        }
        case 'chat:archive': {
          const { chatId } = msg;
          if (msg.archived) {
            if (settingsStore.get().confirmArchive && !(await confirmAction(chatId, 'Archive'))) break;
            stopSession(chatId);
          }
          const archivedAt = msg.archived ? Date.now() : undefined;
          await sessionStore.update(chatId, { archivedAt });
          post({ type: 'chat:archived', chatId, archivedAt });
          break;
        }
        case 'pty:nodeReady':
          if (providerAuth.ownsTerminal(msg.id)) {
            providerAuth.resize(msg.id, msg.cols, msg.rows);
            break;
          }
          await getSessionForNode(msg.id)?.onNodeReady(msg.id, msg.cols, msg.rows);
          break;
        case 'pty:write':
          if (providerAuth.ownsTerminal(msg.id)) providerAuth.write(msg.id, msg.data);
          else getSessionForNode(msg.id)?.writeToNode(msg.id, msg.data);
          break;
        case 'pty:resize':
          if (providerAuth.ownsTerminal(msg.id)) providerAuth.resize(msg.id, msg.cols, msg.rows);
          else getSessionForNode(msg.id)?.resizeNode(msg.id, msg.cols, msg.rows);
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
      providerAuth.dispose();
    });

    panel.webview.html = getPanelHtml(panel.webview, webviewRoot);
  }

  context.subscriptions.push(disposable);
}

function getPanelHtml(webview: vscode.Webview, webviewRoot: string): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.file(path.join(webviewRoot, 'webview.js')));
  const styleUri = webview.asWebviewUri(vscode.Uri.file(path.join(webviewRoot, 'webview.css')));
  // A fresh nonce per load: only our own bundle may run, never injected or inline script.
  const nonce = crypto.randomBytes(16).toString('base64');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource} data:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Agent Pool</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export function deactivate(): void {}
