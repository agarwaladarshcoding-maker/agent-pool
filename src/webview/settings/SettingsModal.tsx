import React, { useEffect, useRef, useState } from 'react';
import { Archive, KeyRound, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { vscodeApi } from '../terminalBus';
import type { AgentStatus } from '../../protocol';
import type { KeepAwakeState } from '../../protocol';
import type { ChatRecord, ProviderAuthState, SettingsState } from '../types';
import { Button } from './primitives';
import { ArchivedPage, GeneralPage, ProvidersPage } from './pages';

export type SettingsPageId = 'general' | 'providers' | 'archived';

const NAV: { group: string; items: { id: SettingsPageId; label: string; icon: typeof Archive }[] }[] = [
  { group: '', items: [{ id: 'general', label: 'General', icon: SlidersHorizontal }] },
  { group: 'Agents', items: [{ id: 'providers', label: 'Providers', icon: KeyRound }] },
  { group: 'Sessions', items: [{ id: 'archived', label: 'Archived', icon: Archive }] },
];

const LABELS: Record<SettingsPageId, string> = {
  general: 'General',
  providers: 'Providers',
  archived: 'Archived',
};

interface SettingsModalProps {
  state: SettingsState | null;
  keepAwake: KeepAwakeState | null;
  agents: AgentStatus[] | null;
  providers: ProviderAuthState[] | null;
  chats: ChatRecord[];
  workspaceName: string;
  onClose: () => void;
}

/** Settings shell: grouped nav, breadcrumb, Restore defaults (layout after T3 Code, MIT). */
export function SettingsModal({ state, keepAwake, agents, providers, chats, workspaceName, onClose }: SettingsModalProps) {
  const [page, setPage] = useState<SettingsPageId>('general');
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const changed =
    state !== null &&
    (Object.keys(state.defaults) as (keyof typeof state.defaults)[]).some(
      (k) => JSON.stringify(state.settings[k]) !== JSON.stringify(state.defaults[k])
    );

  return (
    <div className="ap-set-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} className="ap-set-modal" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1}>
        <nav className="ap-set-nav" aria-label="Settings sections">
          {NAV.map(({ group, items }) => (
            <div key={group || 'root'} className="ap-set-nav-group">
              {group ? <div className="ap-set-nav-label">{group}</div> : null}
              {items.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-current={id === page ? 'page' : undefined}
                  className={`ap-set-nav-item ${id === page ? 'ap-set-nav-active' : ''}`}
                  onClick={() => setPage(id)}
                >
                  <Icon size={14} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="ap-set-main">
          <header className="ap-set-header">
            <span className="ap-set-crumb">Settings</span>
            <span className="ap-set-crumb">/</span>
            <span className="ap-set-crumb-current">{LABELS[page]}</span>
            <div className="ap-set-header-actions">
              {page === 'general' ? (
                <Button
                  variant="ghost"
                  disabled={!changed}
                  onClick={() => vscodeApi.postMessage({ type: 'settings:reset' })}
                  title="Restore default settings"
                >
                  <RotateCcw size={13} />
                  <span>Restore defaults</span>
                </Button>
              ) : null}
              <button type="button" className="ap-set-close" onClick={onClose} aria-label="Close settings">
                <X size={15} />
              </button>
            </div>
          </header>

          <div className="ap-set-body">
            {page === 'general' ? (
              <GeneralPage state={state} agents={agents} keepAwake={keepAwake} />
            ) : page === 'providers' ? (
              <ProvidersPage agents={agents} providers={providers} />
            ) : (
              <ArchivedPage chats={chats} workspaceName={workspaceName} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
