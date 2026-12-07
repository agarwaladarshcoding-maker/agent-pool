import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AGENTS, type AgentId, checkInstalledAgents } from './agents';
import { ChatSession, type ChatSessionEvent } from './chat-session';
import { PtyManager } from './pty-manager';
import { SessionStore, type PersistedSession } from './session-store';
import { removeLegacyAccounts } from './legacy-cleanup';
import { ProviderAuthService } from './provider-auth';
import { DEFAULT_SETTINGS, SettingsStore } from './settings';

export function activate(context: vscode.ExtensionContext): void {
  let currentPanel: vscode.WebviewPanel | null = null;
  const sessionStore = new SessionStore(context.workspaceState);
  const settingsStore = new SettingsStore(context.globalState);
  removeLegacyAccounts(context).catch((err) => {
    console.error('[Agent Pool] failed to remove legacy accounts', err);
  });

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

    const wireSessionEvents = (session: ChatSession) => {
      session.on('ui', async (event: ChatSessionEvent) => {
        if (event.type === 'session:cliId') {
          await sessionStore.update(event.chatId, {
            cliSessionId: event.cliSessionId,
          });
        }
        panel.webview.postMessage(event);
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

    const providerAuth = new ProviderAuthService((providers) =>
      panel.webview.postMessage({ type: 'providers:state', providers })
    );
    const isAgentId = (v: unknown): v is AgentId =>
      typeof v === 'string' && Object.prototype.hasOwnProperty.call(AGENTS, v);

    // A CLI's login can finish while its terminal stays open; re-check when the user comes back.
    panel.onDidChangeViewState(({ webviewPanel }) => {
      if (!webviewPanel.active) return;
      for (const p of providerAuth.list()) if (p.busy) void providerAuth.probe(p.id);
    });

    const postSettings = (settings = settingsStore.get()) =>
      panel.webview.postMessage({ type: 'settings:state', settings, defaults: DEFAULT_SETTINGS });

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

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'webview:ready': {
          postSettings();
          panel.webview.postMessage({ type: 'providers:state', providers: providerAuth.list() });
          void providerAuth.probeAll();
          const saved = sessionStore.listForWorkspace(cwd);
          panel.webview.postMessage({
            type: 'sessions:hydrated',
            sessions: saved,
            workspaceName,
          });
          const agents = await checkInstalledAgents();
          panel.webview.postMessage({
            type: 'agents:list',
            agents,
            workspaceName,
          });
          break;
        }
        case 'provider:recheck':
          if (isAgentId(msg.id)) void providerAuth.probe(msg.id);
          else void providerAuth.probeAll();
          break;
        case 'provider:signIn':
          if (isAgentId(msg.id)) providerAuth.signIn(msg.id, msg.method);
          break;
        case 'provider:signOut':
          if (isAgentId(msg.id)) await providerAuth.signOut(msg.id);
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

          const chatId =
            typeof msg.chatId === 'string' && msg.chatId
              ? msg.chatId
              : `chat-${Date.now()}-${++chatCounter}`;
          if (sessions.has(chatId)) return;

          const allowedWorkers = Array.isArray(msg.allowedWorkers)
            ? (msg.allowedWorkers.filter(
                (id: unknown) => typeof id === 'string' && id in AGENTS
              ) as AgentId[])
            : [];

          const initialPrompt =
            typeof msg.initialPrompt === 'string' ? msg.initialPrompt : undefined;
          const title =
            typeof msg.title === 'string' && msg.title.trim()
              ? msg.title.trim()
              : `${AGENTS[orchId].displayName} session`;

          const session = new ChatSession({
            chatId,
            ptyManager,
            orchestratorId: orchId,
            allowedWorkers,
            cwd,
            initialPrompt,
          });
          sessions.set(chatId, session);

          const record: PersistedSession = {
            id: chatId,
            title,
            titleAutoGenerated: Boolean(msg.titleAutoGenerated),
            pinned: Boolean(msg.pinned),
            createdAt: typeof msg.createdAt === 'number' ? msg.createdAt : Date.now(),
            workspacePath: cwd,
            workspaceName,
            orchestratorId: orchId,
            allowedWorkers,
            cliSessionId: session.cliSessionId,
          };
          await sessionStore.upsert(record);

          wireSessionEvents(session);
          session.start();
          break;
        }
        case 'chat:resume': {
          const chatId = msg.chatId as string;
          if (!chatId || sessions.has(chatId)) return;
          const saved = sessionStore.getById(chatId);
          if (!saved || !AGENTS[saved.orchestratorId]) return;

          const session = new ChatSession({
            chatId: saved.id,
            ptyManager,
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
          if (typeof msg.chatId === 'string' && typeof msg.title === 'string') {
            await sessionStore.update(msg.chatId, {
              title: msg.title.trim(),
              titleAutoGenerated: false,
            });
          }
          break;
        }
        case 'chat:pin': {
          if (typeof msg.chatId === 'string' && typeof msg.pinned === 'boolean') {
            await sessionStore.update(msg.chatId, { pinned: msg.pinned });
          }
          break;
        }
        case 'chat:delete': {
          const chatId = msg.chatId;
          if (typeof chatId !== 'string' || !chatId) break;
          if (settingsStore.get().confirmDelete && !(await confirmAction(chatId, 'Delete'))) break;
          stopSession(chatId);
          await sessionStore.remove(chatId);
          panel.webview.postMessage({ type: 'chat:deleted', chatId });
          break;
        }
        case 'chat:archive': {
          const chatId = msg.chatId;
          if (typeof chatId !== 'string' || typeof msg.archived !== 'boolean') break;
          if (msg.archived) {
            if (settingsStore.get().confirmArchive && !(await confirmAction(chatId, 'Archive'))) break;
            stopSession(chatId);
          }
          const archivedAt = msg.archived ? Date.now() : undefined;
          await sessionStore.update(chatId, { archivedAt });
          panel.webview.postMessage({ type: 'chat:archived', chatId, archivedAt });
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
      providerAuth.dispose();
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
