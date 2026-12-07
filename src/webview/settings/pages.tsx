import React from 'react';
import { Activity, ArchiveRestore, Trash2 } from 'lucide-react';
import { ProviderCard } from './ProviderCard';
import { vscodeApi } from '../terminalBus';
import type { AgentStatus } from '../../protocol';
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

      <SettingsGroup title="Provider health">
        <SettingsRow
          title="Automatic health check"
          htmlFor="set-health-every"
          description="Re-checks every CLI's sign-in on a schedule and warns you when one stops working."
          control={
            <Select
              id="set-health-every"
              value={String(settings.healthCheckMinutes)}
              onChange={(v) => update({ healthCheckMinutes: Number(v) as AgentPoolSettings['healthCheckMinutes'] })}
              options={[
                { value: '0', label: 'Off' },
                { value: '5', label: 'Every 5 minutes' },
                { value: '10', label: 'Every 10 minutes' },
                { value: '30', label: 'Every 30 minutes' },
                { value: '60', label: 'Every hour' },
              ]}
            />
          }
        />
        <SettingsRow
          title="Send a test request"
          htmlFor="set-health-live"
          description="Scheduled checks also send each CLI one tiny request, to prove the model answers. Uses a little of each plan's quota."
          control={
            <Switch
              id="set-health-live"
              label="Send a test request"
              checked={settings.healthCheckLive}
              disabled={settings.healthCheckMinutes === 0}
              onChange={(v) => update({ healthCheckLive: v })}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title="Folder access">
        <SettingsRow
          title="Edit this folder without asking"
          htmlFor="set-workspace-edit"
          description="The orchestrator reads and edits files in the open folder (and the other workspace folders) directly. Folders outside the workspace still ask first. Claude Code and Antigravity; applies to new and resumed sessions."
          control={
            <Switch
              id="set-workspace-edit"
              label="Edit this folder without asking"
              checked={settings.workspaceAutoEdit}
              onChange={(v) => update({ workspaceAutoEdit: v })}
            />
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
        Each CLI keeps its own sign-in; Agent Pool never stores keys or tokens. Sign in runs the CLI's own login
        right here: open the link, approve in your browser, and paste a code back if the CLI asks for one.
      </p>
      <div className="ap-prov-toolbar">
        <Button
          disabled={providers.some((p) => p.health.running)}
          onClick={() => vscodeApi.postMessage({ type: 'provider:healthCheck' })}
        >
          <Activity size={13} /> Check all now
        </Button>
      </div>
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
