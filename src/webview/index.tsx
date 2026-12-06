import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Code2, Network } from 'lucide-react';
import { ChatCliPane } from './ChatCliPane';
import { ChatHeader } from './ChatHeader';
import { ChatsSidebar } from './ChatsSidebar';
import { MapView } from './MapView';
import { NewChatForm, type AgentStatus } from './NewChatForm';
import { SendBar } from './SendBar';
import { clearTerminalBuffer, dispatchPtyEvent, vscodeApi } from './terminalBus';
import type { ChatRecord, ViewMode } from './types';
import './styles.css';

type WebviewInbound =
  | { type: 'agents:list'; agents: AgentStatus[] }
  | { type: 'ui:openNewChat' }
  | {
      type: 'node:add';
      chatId: string;
      node: {
        id: string;
        title: string;
        role: 'orchestrator' | 'worker';
        x: number;
        y: number;
        parentId?: string;
        startedAt?: number;
        task?: string;
      };
    }
  | { type: 'node:remove'; chatId: string; id: string }
  | { type: 'pty:data'; chatId: string; id: string; data: string }
  | { type: 'pty:exit'; chatId: string; id: string; exitCode: number };

function App(): React.ReactElement {
  const [agents, setAgents] = useState<AgentStatus[] | null>(null);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [showNewChatModal, setShowNewChatModal] = useState(true);
  const chatCounterRef = useRef(0);

  useEffect(() => {
    const onMessage = (event: MessageEvent<WebviewInbound>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'agents:list') {
        setAgents(msg.agents);
      } else if (msg.type === 'ui:openNewChat') {
        setShowNewChatModal(true);
        vscodeApi.postMessage({ type: 'agents:refresh' });
      } else if (msg.type === 'node:add') {
        const { id, title, role, parentId, startedAt, task } = msg.node;
        setChats((prev) =>
          prev.map((chat) =>
            chat.id !== msg.chatId
              ? chat
              : {
                  ...chat,
                  mapAgents: [
                    ...chat.mapAgents,
                    {
                      id,
                      title,
                      role,
                      parentId,
                      startedAt: startedAt ?? Date.now(),
                      task,
                    },
                  ],
                }
          )
        );
      } else if (msg.type === 'node:remove') {
        clearTerminalBuffer(msg.id);
        setChats((prev) =>
          prev.map((chat) => {
            if (chat.id !== msg.chatId) return chat;
            const removed = chat.mapAgents.find((a) => a.id === msg.id);
            return {
              ...chat,
              mapAgents: chat.mapAgents.filter((a) => a.id !== msg.id),
              completedWorkers:
                removed?.role === 'worker'
                  ? chat.completedWorkers + 1
                  : chat.completedWorkers,
            };
          })
        );
      } else if (msg.type === 'pty:exit') {
        setChats((prev) =>
          prev.map((chat) =>
            chat.id !== msg.chatId
              ? chat
              : {
                  ...chat,
                  mapAgents: chat.mapAgents.map((a) =>
                    a.id === msg.id ? { ...a, exitCode: msg.exitCode } : a
                  ),
                }
          )
        );
        dispatchPtyEvent(msg);
      } else if (msg.type === 'pty:data') {
        dispatchPtyEvent(msg);
      }
    };

    window.addEventListener('message', onMessage);
    vscodeApi.postMessage({ type: 'webview:ready' });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const handleStartChat = (
    orchestratorId: AgentStatus['id'],
    allowedWorkers: AgentStatus['id'][]
  ) => {
    const num = ++chatCounterRef.current;
    const chatId = `chat-${num}`;
    const agentInfo = agents?.find((a) => a.id === orchestratorId);
    const title = `Chat ${num}: ${agentInfo?.displayName ?? orchestratorId}`;

    const newChat: ChatRecord = {
      id: chatId,
      title,
      orchestratorId,
      allowedWorkers,
      activeView: 'cli',
      mapAgents: [],
      completedWorkers: 0,
    };

    setChats((prev) => [...prev, newChat]);
    setActiveChatId(chatId);
    setShowNewChatModal(false);

    vscodeApi.postMessage({
      type: 'chat:start',
      chatId,
      orchestratorId,
      allowedWorkers,
    });
  };

  const handleCloseChat = (chatId: string) => {
    vscodeApi.postMessage({ type: 'chat:close', chatId });
    setChats((prev) => {
      const target = prev.find((c) => c.id === chatId);
      if (target) {
        for (const a of target.mapAgents) {
          clearTerminalBuffer(a.id);
        }
      }
      const remaining = prev.filter((c) => c.id !== chatId);
      if (activeChatId === chatId) {
        const nextActive = remaining[remaining.length - 1]?.id ?? null;
        setActiveChatId(nextActive);
        if (!nextActive) {
          setShowNewChatModal(true);
        }
      }
      return remaining;
    });
  };

  const setChatViewMode = (chatId: string, view: ViewMode) => {
    setChats((prev) =>
      prev.map((c) => (c.id === chatId ? { ...c, activeView: view } : c))
    );
  };

  const handleSend = (targetNodeId: string, text: string) => {
    vscodeApi.postMessage({ type: 'pty:write', id: targetNodeId, data: text });
    setTimeout(() => {
      vscodeApi.postMessage({ type: 'pty:write', id: targetNodeId, data: '\r' });
    }, 100);
  };

  const activeChat = chats.find((c) => c.id === activeChatId) ?? null;

  return (
    <div className="ap-workbench">
      <ChatHeader activeChat={activeChat} />

      <div className="ap-workbench-body">
        <ChatsSidebar
          chats={chats}
          activeChatId={activeChatId}
          onSelectChat={(id) => {
            setActiveChatId(id);
            setShowNewChatModal(false);
          }}
          onNewChat={() => {
            setShowNewChatModal(true);
            vscodeApi.postMessage({ type: 'agents:refresh' });
          }}
          onCloseChat={handleCloseChat}
        />

        <div className="ap-content-col">
          {activeChat ? (
            <>
              <div className="ap-view-tabs">
                <button
                  type="button"
                  className={`ap-view-tab ${activeChat.activeView === 'map' ? 'ap-view-tab-active' : ''}`}
                  onClick={() => setChatViewMode(activeChat.id, 'map')}
                >
                  <Network size={13} />
                  <span>Map View</span>
                </button>
                <button
                  type="button"
                  className={`ap-view-tab ${activeChat.activeView === 'cli' ? 'ap-view-tab-active' : ''}`}
                  onClick={() => setChatViewMode(activeChat.id, 'cli')}
                >
                  <Code2 size={13} />
                  <span>CLI View</span>
                </button>
              </div>

              <div className="ap-main">
                {chats.map((chat) => (
                  <ChatCliPane
                    key={chat.id}
                    chatId={chat.id}
                    visible={chat.id === activeChat.id && chat.activeView === 'cli'}
                  />
                ))}
                {activeChat.activeView === 'map' ? (
                  <div className="ap-view-panel">
                    <MapView
                      agents={activeChat.mapAgents}
                      completedWorkers={activeChat.completedWorkers}
                    />
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <div className="ap-empty-workspace">
              <span>Click &ldquo;+ New Chat&rdquo; to launch an agent pool session.</span>
            </div>
          )}

          {showNewChatModal ? (
            <div className="ap-modal-overlay">
              <NewChatForm
                agents={agents}
                onStart={handleStartChat}
                onCancel={chats.length > 0 ? () => setShowNewChatModal(false) : undefined}
              />
            </div>
          ) : null}
        </div>
      </div>

      <SendBar agents={activeChat?.mapAgents ?? []} onSend={handleSend} />
    </div>
  );
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}
createRoot(rootEl).render(<App />);
