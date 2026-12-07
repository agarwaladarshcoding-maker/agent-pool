import React, { useState } from 'react';
import { ArchiveRestore, LogIn, LogOut, RefreshCw, Trash2 } from 'lucide-react';
import { vscodeApi } from '../terminalBus';
import type { AgentStatus } from '../NewChatForm';
import type { AgentPoolSettings, ChatRecord, ProviderAuthState, SettingsState } from '../types';
import { Button, Select, SettingsGroup, SettingsRow, Switch } from './primitives';

const update = (patch: Partial<AgentPoolSettings>) => vscodeApi.postMessage({ type: 'settings:update', patch });

function formatAgo(ts: number): string {
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/* ---------- General ---------- */

export function GeneralPage({ state, agents }: { state: SettingsState | null; agents: AgentStatus[] | null }) {
  if (!state) return <div className="ap-set-empty">Loading settings…</div>;
  const { settings } = state;
  const installed = (agents ?? []).filter((a) => a.installed);
  const workerChoices = installed.filter((a) => !a.orchestratorOnly);

  const toggleWorker = (id: AgentStatus['id']) =>
    update({
      defaultWorkers: settings.defaultWorkers.includes(id)
        ? settings.defaultWorkers.filter((w) => w !== id)
        : [...settings.defaultWorkers, id],
    });

  return (
    <>
      <SettingsGroup title="New sessions">
        <SettingsRow
          title="Default orchestrator"
          htmlFor="set-default-orch"
          description="Preselected when you start a new session."
          control={
            <Select<AgentPoolSettings['defaultOrchestrator']>
              id="set-default-orch"
              value={settings.defaultOrchestrator}
              onChange={(v) => update({ defaultOrchestrator: v })}
              options={[
                { value: '', label: 'First installed' },
                ...(agents ?? []).map((a) => ({
                  value: a.id,
                  label: a.installed ? a.displayName : `${a.displayName} (not installed)`,
                  disabled: !a.installed,
                })),
              ]}
            />
          }
        />
        <SettingsRow
          title="Default workers"
          description="Agents the orchestrator may start, preselected in New Session."
          control={
            workerChoices.length === 0 ? (
              <span className="ap-set-muted">{agents ? 'No installed agents' : 'Checking…'}</span>
            ) : (
              <div className="ap-set-chips">
                {workerChoices.map((a) => {
                  const on = settings.defaultWorkers.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={on}
                      className={`ap-set-chip ${on ? 'ap-set-chip-on' : ''}`}
                      onClick={() => toggleWorker(a.id)}
                    >
                      {a.displayName}
                    </button>
                  );
                })}
              </div>
            )
          }
        />
      </SettingsGroup>

      <SettingsGroup title="Confirmations">
        <SettingsRow
          title="Delete confirmation"
          htmlFor="set-confirm-delete"
          description="Ask before deleting a session and its saved history."
          control={
            <Switch
              id="set-confirm-delete"
              label="Delete confirmation"
              checked={settings.confirmDelete}
              onChange={(v) => update({ confirmDelete: v })}
            />
          }
        />
        <SettingsRow
          title="Archive confirmation"
          htmlFor="set-confirm-archive"
          description="Ask before archiving a session."
          control={
            <Switch
              id="set-confirm-archive"
              label="Archive confirmation"
              checked={settings.confirmArchive}
              onChange={(v) => update({ confirmArchive: v })}
            />
          }
        />
      </SettingsGroup>
    </>
  );
}

/* ---------- Providers ---------- */

const STATUS_LABEL: Record<ProviderAuthState['status'], string> = {
  checking: 'Checking…',
  signedIn: 'Signed in',
  signedOut: 'Signed out',
  unknown: 'Status unknown',
  notInstalled: 'Not installed',
  error: 'Check failed',
};

/** Hides an email until clicked (after T3 Code's RedactedSensitiveText). */
function RedactedEmail({ email }: { email: string }) {
  const [shown, setShown] = useState(false);
  const [user, domain] = email.split('@');
  const masked = `${user.slice(0, 1)}•••${domain ? `@${domain}` : ''}`;
  return (
    <button
      type="button"
      className="ap-set-redacted"
      onClick={() => setShown((v) => !v)}
      aria-label={shown ? 'Hide email' : 'Reveal email'}
      title={shown ? 'Click to hide' : 'Click to reveal'}
    >
      {shown ? email : masked}
    </button>
  );
}

function ProviderCard({ agent, auth }: { agent?: AgentStatus; auth: ProviderAuthState }) {
  const [method, setMethod] = useState(auth.signInMethods[0]?.id ?? 'default');
  const send = (type: string, extra: Record<string, unknown> = {}) =>
    vscodeApi.postMessage({ type, id: auth.id, ...extra });
  const installed = auth.status !== 'notInstalled' && agent?.installed !== false;
  const working = auth.busy || auth.status === 'checking';

  const description =
    auth.status === 'signedIn' && auth.email ? (
      <>
        Signed in as <RedactedEmail email={auth.email} />
        {auth.detail ? ` · ${auth.detail}` : ''}
      </>
    ) : auth.busy ? (
      'Finish in the terminal that opened, then come back here.'
    ) : (
      auth.detail ??
      (auth.status === 'signedOut' ? 'Not signed in.' : auth.status === 'checking' ? 'Checking sign-in…' : '')
    );

  return (
    <SettingsGroup
      title={auth.displayName}
      aside={agent?.version ? <span className="ap-set-muted">{agent.version}</span> : undefined}
    >
      {!installed ? (
        <SettingsRow
          title="Not installed"
          description={
            <>
              <code>{auth.id}</code> was not found on your PATH. Install it, then re-check.
            </>
          }
          control={
            <Button onClick={() => send('provider:recheck')}>
              <RefreshCw size={13} /> Re-check
            </Button>
          }
        />
      ) : (
        <SettingsRow
          title={
            <>
              Account
              <span className={`ap-set-pill ap-set-pill-${auth.status}`}>{STATUS_LABEL[auth.status]}</span>
            </>
          }
          description={<span role="status">{description}</span>}
          control={
            <>
              {auth.status !== 'signedIn' && auth.signInMethods.length > 1 ? (
                <Select
                  value={method}
                  onChange={setMethod}
                  options={auth.signInMethods.map((m) => ({ value: m.id, label: m.label }))}
                />
              ) : null}
              {auth.status !== 'signedIn' ? (
                <Button variant="primary" disabled={working} onClick={() => send('provider:signIn', { method })}>
                  <LogIn size={13} /> Sign in
                </Button>
              ) : null}
              {auth.canSignOut && auth.status !== 'signedOut' ? (
                <Button disabled={working} onClick={() => send('provider:signOut')}>
                  <LogOut size={13} /> Sign out
                </Button>
              ) : null}
              <Button
                variant="ghost"
                aria-label={`Re-check ${auth.displayName}`}
                title="Re-check"
                disabled={auth.status === 'checking'}
                onClick={() => send('provider:recheck')}
              >
                <RefreshCw size={13} className={auth.status === 'checking' ? 'ap-spin' : undefined} />
              </Button>
            </>
          }
        />
      )}
    </SettingsGroup>
  );
}

export function ProvidersPage({
  agents,
  providers,
}: {
  agents: AgentStatus[] | null;
  providers: ProviderAuthState[] | null;
}) {
  if (!providers) return <div className="ap-set-empty">Checking providers…</div>;
  return (
    <>
      <p className="ap-set-intro">
        Agent Pool never stores provider keys. Each CLI keeps its own sign-in; signing in opens the CLI's own
        login in a terminal.
      </p>
      {providers.map((p) => (
        <ProviderCard key={p.id} auth={p} agent={agents?.find((a) => a.id === p.id)} />
      ))}
    </>
  );
}

/* ---------- Archived ---------- */

export function ArchivedPage({ chats, workspaceName }: { chats: ChatRecord[]; workspaceName: string }) {
  const archived = chats
    .filter((c) => c.archivedAt && c.workspaceName === workspaceName)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));

  return (
    <SettingsGroup title={`Archived in ${workspaceName}`}>
      {archived.length === 0 ? (
        <div className="ap-set-empty">No archived sessions.</div>
      ) : (
        archived.map((c) => (
          <SettingsRow
            key={c.id}
            title={c.title}
            description={`${c.orchestratorId} · archived ${formatAgo(c.archivedAt!)}`}
            control={
              <>
                <Button onClick={() => vscodeApi.postMessage({ type: 'chat:archive', chatId: c.id, archived: false })}>
                  <ArchiveRestore size={13} /> Restore
                </Button>
                <Button
                  variant="danger"
                  aria-label={`Delete ${c.title}`}
                  title="Delete"
                  onClick={() => vscodeApi.postMessage({ type: 'chat:delete', chatId: c.id })}
                >
                  <Trash2 size={13} />
                </Button>
              </>
            }
          />
        ))
      )}
    </SettingsGroup>
  );
}
