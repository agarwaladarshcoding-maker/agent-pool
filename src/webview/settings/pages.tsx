import React from 'react';
import { ArchiveRestore, RefreshCw, Trash2 } from 'lucide-react';
import { vscodeApi } from '../terminalBus';
import type { AgentStatus } from '../NewChatForm';
import type { AgentPoolSettings, ChatRecord, SettingsState } from '../types';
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

/* ---------- Providers (sign-in status and actions arrive in phase 4) ---------- */

export function ProvidersPage({ agents }: { agents: AgentStatus[] | null }) {
  return (
    <SettingsGroup title="Agent CLIs">
      {!agents ? (
        <div className="ap-set-empty">Checking installed agents…</div>
      ) : (
        agents.map((a) => (
          <SettingsRow
            key={a.id}
            title={a.displayName}
            description={
              <>
                <code>{a.id}</code>
                {a.version ? ` · ${a.version}` : ''}
              </>
            }
            control={
              <span className={`ap-set-status ${a.installed ? 'ap-set-status-ok' : ''}`}>
                {a.installed ? 'Installed' : 'Not found on PATH'}
              </span>
            }
          />
        ))
      )}
      <SettingsRow
        title="Re-check"
        description="Look for installed agent CLIs again. Agent Pool never stores provider keys: each CLI keeps its own sign-in."
        control={
          <Button onClick={() => vscodeApi.postMessage({ type: 'agents:refresh' })}>
            <RefreshCw size={13} /> Re-check
          </Button>
        }
      />
    </SettingsGroup>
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
