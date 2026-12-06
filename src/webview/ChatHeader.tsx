import React, { useState } from 'react';
import { Code2, Network, PanelLeft, Pencil, Pin } from 'lucide-react';
import type { ChatRecord, ViewMode } from './types';

interface ChatHeaderProps {
  activeChat: ChatRecord | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onChangeView: (view: ViewMode) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onTogglePinChat: (chatId: string) => void;
}

export function ChatHeader({
  activeChat,
  sidebarOpen,
  onToggleSidebar,
  onChangeView,
  onRenameChat,
  onTogglePinChat,
}: ChatHeaderProps): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const orch = activeChat?.mapAgents.find((a) => a.role === 'orchestrator');
  const exited = !activeChat?.isLive || (orch && typeof orch.exitCode === 'number');
  const workerCount = activeChat
    ? activeChat.mapAgents.filter((a) => a.role === 'worker').length
    : 0;

  const commit = () => {
    if (activeChat && draft.trim()) {
      onRenameChat(activeChat.id, draft.trim());
    }
    setEditing(false);
  };

  return (
    <header className="ap-editor-header">
      <div className="ap-editor-header-left">
        <button
          type="button"
          className="ap-icon-btn"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? 'Hide sessions sidebar' : 'Show sessions sidebar'}
          title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        >
          <PanelLeft size={15} />
        </button>

        {activeChat ? (
          <div className="ap-header-meta">
            <span className={`ap-status-dot ${exited ? 'ap-dot-grey' : 'ap-dot-live'}`} />
            {editing ? (
              <input
                type="text"
                className="ap-header-rename-input"
                value={draft}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commit();
                  } else if (e.key === 'Escape') {
                    setEditing(false);
                  }
                }}
              />
            ) : (
              <span
                className="ap-header-chat-title"
                title="Double-click to rename session"
                onDoubleClick={() => {
                  setDraft(activeChat.title);
                  setEditing(true);
                }}
              >
                {activeChat.title}
              </span>
            )}

            <button
              type="button"
              className="ap-header-mini-btn"
              aria-label="Rename session"
              title="Rename session"
              onClick={() => {
                setDraft(activeChat.title);
                setEditing(true);
              }}
            >
              <Pencil size={12} />
            </button>

            <button
              type="button"
              className={`ap-header-mini-btn ${activeChat.pinned ? 'ap-header-mini-active' : ''}`}
              aria-label={activeChat.pinned ? 'Unpin session' : 'Pin session'}
              title={activeChat.pinned ? 'Unpin session' : 'Pin session'}
              onClick={() => onTogglePinChat(activeChat.id)}
            >
              <Pin size={12} />
            </button>

            {activeChat.cliSessionId ? (
              <span className="ap-session-id-pill" title={`Session ID: ${activeChat.cliSessionId}`}>
                #{activeChat.cliSessionId.slice(0, 8)}
              </span>
            ) : null}

            {activeChat.allowedWorkers.length > 0 ? (
              <span className="ap-allowed-pill" title="Allowed subagents">
                Workers: {activeChat.allowedWorkers.join(', ')}
              </span>
            ) : null}

            {workerCount > 0 ? (
              <span className="ap-running-pill">{workerCount} running</span>
            ) : null}
          </div>
        ) : (
          <span className="ap-brand-name">Agent Pool</span>
        )}
      </div>

      {activeChat ? (
        <div className="ap-view-switch" role="tablist" aria-label="Workspace view">
          <button
            type="button"
            role="tab"
            aria-selected={activeChat.activeView === 'cli'}
            className={`ap-view-tab ${activeChat.activeView === 'cli' ? 'ap-view-tab-active' : ''}`}
            onClick={() => onChangeView('cli')}
          >
            <Code2 size={13} />
            <span>CLI</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeChat.activeView === 'map'}
            className={`ap-view-tab ${activeChat.activeView === 'map' ? 'ap-view-tab-active' : ''}`}
            onClick={() => onChangeView('map')}
          >
            <Network size={13} />
            <span>Map</span>
          </button>
        </div>
      ) : null}
    </header>
  );
}
