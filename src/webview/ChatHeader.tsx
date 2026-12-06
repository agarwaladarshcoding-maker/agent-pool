import React from 'react';
import { Code2, Network, PanelLeft, Users } from 'lucide-react';
import type { ChatRecord, ViewMode } from './types';

interface ChatHeaderProps {
  activeChat: ChatRecord | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onChangeView: (view: ViewMode) => void;
}

export function ChatHeader({
  activeChat,
  sidebarOpen,
  onToggleSidebar,
  onChangeView,
}: ChatHeaderProps): React.ReactElement {
  const orch = activeChat?.mapAgents.find((a) => a.role === 'orchestrator');
  const exited = orch && typeof orch.exitCode === 'number';
  const workerCount = activeChat
    ? activeChat.mapAgents.filter((a) => a.role === 'worker').length
    : 0;

  return (
    <header className="ap-editor-header">
      <div className="ap-editor-header-left">
        <button
          type="button"
          className="ap-icon-btn"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? 'Hide chats sidebar' : 'Show chats sidebar'}
          title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        >
          <PanelLeft size={15} />
        </button>

        <div className="ap-brand">
          <Users size={15} />
          <span className="ap-brand-name">Agent Pool</span>
        </div>

        {activeChat ? (
          <>
            <div className="ap-header-divider" />
            <div className="ap-header-meta">
              <span className={`ap-status-dot ${exited ? 'ap-dot-grey' : 'ap-dot-green'}`} />
              <span className="ap-header-chat-title">{activeChat.title}</span>
              {activeChat.allowedWorkers.length > 0 ? (
                <span className="ap-allowed-pill" title="Allowed workers for this chat">
                  Allowed: {activeChat.allowedWorkers.join(', ')}
                </span>
              ) : (
                <span className="ap-allowed-pill">No workers</span>
              )}
              {workerCount > 0 ? (
                <span className="ap-running-pill">
                  {workerCount} running
                </span>
              ) : null}
            </div>
          </>
        ) : null}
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
