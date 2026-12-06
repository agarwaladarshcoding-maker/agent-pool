import React from 'react';
import { Plus, X } from 'lucide-react';
import type { ChatRecord } from './types';

interface ChatsSidebarProps {
  chats: ChatRecord[];
  activeChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onCloseChat: (chatId: string) => void;
}

export function ChatsSidebar({
  chats,
  activeChatId,
  onSelectChat,
  onNewChat,
  onCloseChat,
}: ChatsSidebarProps): React.ReactElement {
  return (
    <aside className="ap-chats-sidebar">
      <div className="ap-chats-new-wrap">
        <button type="button" className="ap-new-chat-btn" onClick={onNewChat}>
          <Plus size={14} />
          <span>New Chat</span>
        </button>
      </div>
      <div className="ap-chats-section-label">Sessions</div>
      <div className="ap-chats-list">
        {chats.length === 0 ? (
          <div className="ap-chats-empty">No active sessions.</div>
        ) : (
          chats.map((chat) => {
            const isActive = chat.id === activeChatId;
            const orch = chat.mapAgents.find((a) => a.role === 'orchestrator');
            const exited = orch && typeof orch.exitCode === 'number';
            const workers = chat.mapAgents.filter((a) => a.role === 'worker').length;

            return (
              <div
                key={chat.id}
                role="button"
                tabIndex={0}
                className={`ap-chat-item ${isActive ? 'ap-chat-item-active' : ''}`}
                onClick={() => onSelectChat(chat.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectChat(chat.id);
                  }
                }}
              >
                <span className={`ap-status-dot ${exited ? 'ap-dot-grey' : 'ap-dot-green'}`} />
                <div className="ap-chat-item-info">
                  <div className="ap-chat-item-title">{chat.title}</div>
                  <div className="ap-chat-item-sub">
                    {workers > 0
                      ? `${workers} subagent${workers > 1 ? 's' : ''} active`
                      : `${chat.activeView.toUpperCase()} view`}
                  </div>
                </div>
                <button
                  type="button"
                  className="ap-chat-close-btn"
                  aria-label={`Close ${chat.title}`}
                  title="Close session"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseChat(chat.id);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
