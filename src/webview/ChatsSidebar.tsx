import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, Folder, MoreHorizontal, Pencil, Pin, Plus, Search, Settings, Trash2 } from 'lucide-react';
import { formatClock, sessionDisplayName, type ChatRecord } from './types';
import { MarqueeText } from './MarqueeText';
import { useNow } from './useNow';

interface ChatsSidebarProps {
  workspaceName: string;
  chats: ChatRecord[];
  activeChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onNewSession: () => void;
  onRenameChat: (chatId: string, title: string) => void;
  onArchiveChat: (chatId: string) => void;
  onDeleteChat: (chatId: string) => void;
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
  onArchiveChat,
  onDeleteChat,
  onOpenSettings,
}: ChatsSidebarProps): React.ReactElement {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [ageNow, setAgeNow] = useState(() => Date.now());
  const [menu, setMenu] = useState<{ chatId: string; top: number; left: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    const timer = setInterval(() => setAgeNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const visibleChats = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = chats.filter(
      (c) =>
        !c.archivedAt &&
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

  const anyOrchestratorRunning = visibleChats.some((chat) => {
    const orch = chat.mapAgents.find((a) => a.role === 'orchestrator');
    return Boolean(chat.isLive && orch && orch.endedAt === undefined);
  });
  const clockNow = useNow(anyOrchestratorRunning);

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
            const exited =
              !chat.isLive ||
              Boolean(orch && (typeof orch.exitCode === 'number' || orch.endedAt !== undefined));
            const workers = chat.mapAgents.filter((a) => a.role === 'worker').length;
            const isEditing = editingId === chat.id;
            const displayTitle = sessionDisplayName(chat);
            const clock = orch
              ? formatClock((orch.endedAt ?? clockNow) - (orch.runningSince ?? orch.startedAt))
              : '';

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
                      <MarqueeText
                        text={displayTitle}
                        hoverOn="row"
                        className="ap-chat-item-title"
                      />
                      {chat.pinned ? <Pin size={11} className="ap-pinned-icon" /> : null}
                    </div>
                  )}
                  <div className="ap-chat-item-sub">
                    <span>{orch?.title ?? chat.orchestratorId}</span>
                    {orch ? (
                      <>
                        <span>·</span>
                        <span className="ap-chat-clock">{clock}</span>
                      </>
                    ) : null}
                    <span>·</span>
                    <span>
                      {!chat.isLive
                        ? `saved · ${formatAge(chat.createdAt, ageNow)}`
                        : workers > 0
                          ? `${workers} running`
                          : formatAge(chat.createdAt, ageNow)}
                    </span>
                  </div>
                </div>

                <div className="ap-chat-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className={`ap-chat-action-btn ${menu?.chatId === chat.id ? 'ap-chat-action-open' : ''}`}
                    aria-label={`Actions for ${chat.title}`}
                    aria-haspopup="menu"
                    aria-expanded={menu?.chatId === chat.id}
                    title="More actions"
                    onClick={(e) => {
                      if (menu?.chatId === chat.id) {
                        setMenu(null);
                        return;
                      }
                      const r = e.currentTarget.getBoundingClientRect();
                      setMenu({ chatId: chat.id, top: r.bottom + 4, left: r.left });
                    }}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <button type="button" className="ap-sidebar-settings-row" onClick={onOpenSettings}>
        <Settings size={14} />
        <span>Settings</span>
      </button>

      {menu ? (
        <SessionMenu
          top={menu.top}
          left={menu.left}
          onClose={closeMenu}
          onRename={() => {
            const chat = chats.find((c) => c.id === menu.chatId);
            setEditingId(menu.chatId);
            setDraftTitle(chat?.title ?? '');
          }}
          onArchive={() => onArchiveChat(menu.chatId)}
          onDelete={() => onDeleteChat(menu.chatId)}
        />
      ) : null}
    </aside>
  );
}

const MENU_WIDTH = 168;

/** Session actions menu. Fixed-positioned so the sidebar's overflow never clips it. */
function SessionMenu({
  top,
  left,
  onClose,
  onRename,
  onArchive,
  onDelete,
}: {
  top: number;
  left: number;
  onClose: () => void;
  onRename: () => void;
  onArchive: () => void;
  onDelete: () => void;
}): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onPointerDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? i + 1 : i - 1;
    items[(next + items.length) % items.length]?.focus();
  };

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  const maxLeft = window.innerWidth - MENU_WIDTH - 8;
  const maxTop = window.innerHeight - 120;

  return (
    <div
      ref={ref}
      role="menu"
      className="ap-session-menu"
      style={{ top: Math.min(top, maxTop), left: Math.min(left, maxLeft), width: MENU_WIDTH }}
      onKeyDown={onMenuKeyDown}
    >
      <button type="button" role="menuitem" className="ap-session-menu-item" onClick={run(onRename)}>
        <Pencil size={13} />
        <span>Rename</span>
      </button>
      <button type="button" role="menuitem" className="ap-session-menu-item" onClick={run(onArchive)}>
        <Archive size={13} />
        <span>Archive</span>
      </button>
      <div className="ap-session-menu-sep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="ap-session-menu-item ap-session-menu-danger"
        onClick={run(onDelete)}
      >
        <Trash2 size={13} />
        <span>Delete</span>
      </button>
    </div>
  );
}
