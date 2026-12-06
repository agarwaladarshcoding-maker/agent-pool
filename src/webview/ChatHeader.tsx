import React from 'react';
import { Users } from 'lucide-react';
import type { ChatRecord } from './types';

interface ChatHeaderProps {
  activeChat: ChatRecord | null;
}

export function ChatHeader({ activeChat }: ChatHeaderProps): React.ReactElement {
  const orch = activeChat?.mapAgents.find((a) => a.role === 'orchestrator');
  const exited = orch && typeof orch.exitCode === 'number';
  const agentCount = activeChat ? activeChat.mapAgents.length : 0;
  const workerCount = activeChat
    ? activeChat.mapAgents.filter((a) => a.role === 'worker').length
    : 0;

  return (
    <header className="ap-editor-header">
      <div className="ap-editor-header-left">
        <div className="ap-brand">
          <Users className="ap-brand-icon" />
          <span className="ap-brand-name">Agent Pool</span>
        </div>
        {activeChat ? (
          <>
            <div className="ap-header-divider" />
            <div className="ap-header-meta">
              <span className={`ap-status-dot ${exited ? 'ap-dot-grey' : 'ap-dot-green'}`} />
              <span className="ap-header-chat-title">{activeChat.title}</span>
              <span className="ap-meta-sep">•</span>
              <span>
                {agentCount} {agentCount === 1 ? 'Agent' : 'Agents'}
              </span>
              {workerCount > 0 ? (
                <>
                  <span className="ap-meta-sep">•</span>
                  <span className="ap-text-green">{workerCount} Running</span>
                </>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </header>
  );
}
