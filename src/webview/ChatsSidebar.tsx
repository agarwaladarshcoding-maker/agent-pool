import React, { useEffect, useMemo, useState } from 'react';
import { Folder, Pencil, Pin, Plus, Search, Settings, X } from 'lucide-react';
import type { ChatRecord } from './types';

interface ChatsSidebarProps {
  workspaceName: string;
  chats: ChatRecord[];
  activeChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onNewSession: () => void;
  onRenameChat: (chatId: string, title: string) => void;
  onTogglePinChat: (chatId: string) => void;
  onCloseChat: (chatId: string) => void;
  onOpenSettings: () => void;
}

function formatAge(createdAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - createdAt) / 1000));
  if (sec < 60) return 'just now';
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

export function ChatsSidebar({
  workspaceName,
  chats,
  activeChatId,
  onSelectChat,
  onNewSession,
  onRenameChat,
  onTogglePinChat,
  onCloseChat,
  onOpenSettings,
}: ChatsSidebarProps): React.ReactElement {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const visibleChats = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = chats.filter(
      (c) =>
        c.workspaceName === workspaceName &&
        (!q ||
          c.title.toLowerCase().includes(q) ||
          c.orchestratorId.toLowerCase().includes(q) ||
          (c.cliSessionId?.toLowerCase().includes(q) ?? false))
    );
    return filtered.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.createdAt - a.createdAt;
    });
  }, [chats, workspaceName, query]);

  const commitRename = (chatId: string) => {
    const trimmed = draftTitle.trim();
    if (trimmed) {
      onRenameChat(chatId, trimmed);
    }
    setEditingId(null);
  };

  return (
    <aside className="ap-chats-sidebar">
      <div className="ap-sidebar-top">
        <button type="button" className="ap-new-session-row" onClick={onNewSession}>
          <Plus size={14} />
          <span>New Session</span>
        </button>
        <button
          type="button"
          className="ap-sidebar-settings-btn"
          onClick={onOpenSettings}
          aria-label="Open settings"
          title="Settings"
        >
          <Settings size={14} />
        </button>
      </div>

      <div className="ap-sessions-bar">
        <span className="ap-sessions-label">Sessions</span>
        <button
          type="button"
          className={`ap-sidebar-icon-btn ${searchOpen ? 'ap-sidebar-icon-active' : ''}`}
          aria-label="Filter sessions"
          title="Filter sessions"
          onClick={() => {
            setSearchOpen((v) => !v);
            setQuery('');
          }}
        >
          <Search size={13} />
        </button>
      </div>

      {searchOpen ? (
        <div className="ap-sidebar-search-wrap">
          <input
            type="text"
            className="ap-sidebar-search"
            placeholder="Filter sessions..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </div>
      ) : null}

      <div className="ap-chats-list">
        <div className="ap-folder-group">
          <Folder size={13} className="ap-folder-icon" />
          <span className="ap-folder-name">{workspaceName}</span>
        </div>

        {visibleChats.length === 0 ? (
          <div className="ap-chats-empty">
            {query ? 'No matching sessions' : 'No sessions yet'}
          </div>
        ) : (
          visibleChats.map((chat) => {
            const isActive = chat.id === activeChatId;
            const orch = chat.mapAgents.find((a) => a.role === 'orchestrator');
            const exited = !chat.isLive || (orch && typeof orch.exitCode === 'number');
            const workers = chat.mapAgents.filter((a) => a.role === 'worker').length;
            const isEditing = editingId === chat.id;

            return (
              <div
                key={chat.id}
                role="button"
                tabIndex={0}
                className={`ap-chat-item ${isActive ? 'ap-chat-item-active' : ''}`}
                title={
                  chat.cliSessionId
                    ? `CLI session: ${chat.cliSessionId}${chat.isLive ? '' : ' (click to resume)'}`
                    : chat.title
                }
                onClick={() => {
                  if (!isEditing) onSelectChat(chat.id);
                }}
                onKeyDown={(e) => {
                  if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onSelectChat(chat.id);
                  }
                }}
              >
                <span className={`ap-status-dot ${exited ? 'ap-dot-grey' : 'ap-dot-live'}`} />
                <div className="ap-chat-item-info">
                  {isEditing ? (
                    <input
                      type="text"
                      className="ap-rename-input"
                      value={draftTitle}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onBlur={() => commitRename(chat.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename(chat.id);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <div className="ap-chat-item-title-row">
                      <span className="ap-chat-item-title">{chat.title}</span>
                      {chat.pinned ? <Pin size={11} className="ap-pinned-icon" /> : null}
                    </div>
                  )}
                  <div className="ap-chat-item-sub">
                    <span>{orch?.title ?? chat.orchestratorId}</span>
                    <span>·</span>
                    <span>
                      {!chat.isLive
                        ? `saved · ${formatAge(chat.createdAt, now)}`
                        : workers > 0
                          ? `${workers} running`
                          : formatAge(chat.createdAt, now)}
                    </span>
                  </div>
                </div>

                <div className="ap-chat-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className={`ap-chat-action-btn ${chat.pinned ? 'ap-chat-action-pinned' : ''}`}
                    aria-label={chat.pinned ? 'Unpin session' : 'Pin session'}
                    title={chat.pinned ? 'Unpin' : 'Pin'}
                    onClick={() => onTogglePinChat(chat.id)}
                  >
                    <Pin size={12} />
                  </button>
                  <button
                    type="button"
                    className="ap-chat-action-btn"
                    aria-label="Rename session"
                    title="Rename"
                    onClick={() => {
                      setEditingId(chat.id);
                      setDraftTitle(chat.title);
                    }}
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    className="ap-chat-action-btn ap-chat-action-close"
                    aria-label={`Close ${chat.title}`}
                    title="Delete session"
                    onClick={() => onCloseChat(chat.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
