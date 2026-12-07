import React, { useEffect, useState } from 'react';
import { Bot, KeyRound, LogIn, LogOut, RefreshCw, Trash2, X } from 'lucide-react';
import { vscodeApi } from './terminalBus';
import type { AgentStatus } from './NewChatForm';
import type { Account, AccountProvider } from './types';

type SectionId = 'providers' | 'agents';

const SECTIONS: { id: SectionId; label: string; icon: typeof Bot }[] = [
  { id: 'providers', label: 'Providers', icon: KeyRound },
  { id: 'agents', label: 'Agents', icon: Bot },
];

const PROVIDER_LABELS: Record<AccountProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  cline: 'Cline',
  opencode: 'OpenCode',
  custom: 'Custom',
};

interface SettingsPageProps {
  accounts: Account[];
  agents: AgentStatus[] | null;
  onRefreshAgents: () => void;
  onClose: () => void;
}

export function SettingsPage({
  accounts,
  agents,
  onRefreshAgents,
  onClose,
}: SettingsPageProps): React.ReactElement {
  const [section, setSection] = useState<SectionId>('providers');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const current = SECTIONS.find((s) => s.id === section)!;

  return (
    <div className="ap-settings-modal" role="dialog" aria-label="Settings">
      <nav className="ap-settings-nav">
        <div className="ap-settings-nav-label">Settings</div>
        {SECTIONS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`ap-settings-nav-item ${id === section ? 'ap-settings-nav-active' : ''}`}
            onClick={() => setSection(id)}
          >
            <Icon size={14} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <div className="ap-settings-main">
        <header className="ap-settings-header">
          <span className="ap-settings-crumb">Settings</span>
          <span className="ap-settings-crumb-sep">/</span>
          <span className="ap-settings-title">{current.label}</span>
          <button type="button" className="ap-settings-close" onClick={onClose} aria-label="Close settings">
            <X size={14} />
          </button>
        </header>

        <div className="ap-settings-body">
          {section === 'providers' ? (
            <ProvidersSection accounts={accounts} />
          ) : (
            <AgentsSection agents={agents} onRefresh={onRefreshAgents} />
          )}
        </div>
      </div>
    </div>
  );
}

function ProvidersSection({ accounts }: { accounts: Account[] }): React.ReactElement {
  const [provider, setProvider] = useState<AccountProvider>('anthropic');
  const [name, setName] = useState('');
  const [credential, setCredential] = useState('');
  const canAdd = Boolean(name.trim() && credential.trim());

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdd) return;
    vscodeApi.postMessage({ type: 'account:add', name: name.trim(), provider, credential: credential.trim() });
    setName('');
    setCredential('');
  };

  const send = (type: 'account:login' | 'account:logout' | 'account:remove', id: string) =>
    vscodeApi.postMessage({ type, id });

  const sorted = [...accounts].sort(
    (a, b) => Number(b.loggedIn) - Number(a.loggedIn) || b.createdAt - a.createdAt
  );

  return (
    <>
      <section className="ap-settings-section">
        <h3 className="ap-settings-section-title">Add account</h3>
        <form className="ap-settings-card ap-settings-add" onSubmit={handleAdd}>
          <select
            className="ap-settings-select"
            value={provider}
            onChange={(e) => setProvider(e.target.value as AccountProvider)}
          >
            {Object.entries(PROVIDER_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <input
            className="ap-settings-input"
            placeholder="Name (e.g. Work)"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="ap-settings-input ap-settings-input-grow"
            placeholder="API key / token"
            type="password"
            autoComplete="off"
            value={credential}
            onChange={(e) => setCredential(e.target.value)}
          />
          <button type="submit" className="ap-settings-btn ap-settings-btn-primary" disabled={!canAdd}>
            Add
          </button>
        </form>
        <p className="ap-settings-hint">
          Keys are stored in your OS keychain via VS Code SecretStorage and never sent back to this view.
        </p>
      </section>

      <section className="ap-settings-section">
        <h3 className="ap-settings-section-title">Accounts</h3>
        <div className="ap-settings-card">
          {sorted.length === 0 ? (
            <div className="ap-settings-empty">No accounts yet. Add one above.</div>
          ) : (
            sorted.map((acc) => (
              <div key={acc.id} className="ap-settings-row">
                <div className="ap-settings-row-left">
                  <div className="ap-settings-row-title">
                    {acc.name}
                    {acc.loggedIn ? <span className="ap-settings-badge">Active</span> : null}
                  </div>
                  <div className="ap-settings-row-desc">
                    {PROVIDER_LABELS[acc.provider] ?? acc.provider}
                    {acc.lastLogin ? ` · last used ${new Date(acc.lastLogin).toLocaleDateString()}` : ''}
                  </div>
                </div>
                <div className="ap-settings-row-right">
                  {acc.loggedIn ? (
                    <button type="button" className="ap-settings-btn" onClick={() => send('account:logout', acc.id)}>
                      <LogOut size={13} /> Log out
                    </button>
                  ) : (
                    <button type="button" className="ap-settings-btn" onClick={() => send('account:login', acc.id)}>
                      <LogIn size={13} /> Log in
                    </button>
                  )}
                  <button
                    type="button"
                    className="ap-settings-btn ap-settings-btn-icon"
                    onClick={() => send('account:remove', acc.id)}
                    aria-label={`Remove ${acc.name}`}
                    title="Remove account"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
        <p className="ap-settings-hint">One active account per provider; logging in switches from the previous one.</p>
      </section>
    </>
  );
}

function AgentsSection({
  agents,
  onRefresh,
}: {
  agents: AgentStatus[] | null;
  onRefresh: () => void;
}): React.ReactElement {
  return (
    <section className="ap-settings-section">
      <div className="ap-settings-section-head">
        <h3 className="ap-settings-section-title">Installed agent CLIs</h3>
        <button type="button" className="ap-settings-btn" onClick={onRefresh}>
          <RefreshCw size={13} /> Re-check
        </button>
      </div>
      <div className="ap-settings-card">
        {!agents ? (
          <div className="ap-settings-empty">Checking installed agents…</div>
        ) : (
          agents.map((a) => (
            <div key={a.id} className="ap-settings-row">
              <div className="ap-settings-row-left">
                <div className="ap-settings-row-title">{a.displayName}</div>
                <div className="ap-settings-row-desc">
                  <code>{a.id}</code>
                  {a.version ? ` · ${a.version}` : ''}
                </div>
              </div>
              <span className={`ap-settings-status ${a.installed ? 'ap-ok' : 'ap-missing'}`}>
                {a.installed ? 'Installed' : 'Not found on PATH'}
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
