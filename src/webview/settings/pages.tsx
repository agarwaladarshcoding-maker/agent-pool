import React, { useCallback, useRef, useState } from 'react';
import { Activity, ArchiveRestore, RotateCcw, Trash2 } from 'lucide-react';
import { ProviderCard } from './ProviderCard';
import { vscodeApi } from '../terminalBus';
import { useNow } from '../useNow';
import {
  DEFAULT_CARD_SIZE,
  WORKER_SIZE_LIMITS,
  type AgentStatus,
  type CardSize,
  KeepAwakeState,
  MAX_KEEP_AWAKE_MINUTES,
} from '../../protocol';
import type { AgentPoolSettings, ChatRecord, ProviderAuthState, SettingsState } from '../types';
import { formatClock } from '../types';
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

const SCALE = 0.25;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const snap10 = (v: number) => Math.round(v / 10) * 10;

/** Live-resizable 1/4-scale preview of a CLI's new terminal card plus W/H inputs. */
function CardSizeControl({
  label,
  width,
  height,
  defaults,
  onChange,
}: {
  label: string;
  width: number;
  height: number;
  defaults: CardSize;
  onChange: (size: CardSize) => void;
}) {
  const [w, setW] = useState(width);
  const [h, setH] = useState(height);
  const liveRef = useRef({ w, h });
  liveRef.current = { w, h };
  const wRef = useRef<HTMLInputElement>(null);
  const hRef = useRef<HTMLInputElement>(null);
  const gripRef = useRef<HTMLDivElement>(null);

  const commit = useCallback(
    (key: 'width' | 'height', value: string) => {
      const n = Math.round(Number(value));
      if (!Number.isFinite(n)) return;
      const min = key === 'width' ? WORKER_SIZE_LIMITS.minWidth : WORKER_SIZE_LIMITS.minHeight;
      const max = key === 'width' ? WORKER_SIZE_LIMITS.maxWidth : WORKER_SIZE_LIMITS.maxHeight;
      const next = clamp(n, min, max);
      if (key === 'width') setW(next);
      else setH(next);
      const { w: curW, h: curH } = liveRef.current;
      onChange(key === 'width' ? { width: next, height: curH } : { width: curW, height: next });
    },
    [onChange]
  );

  const reset = useCallback(() => {
    setW(defaults.width);
    setH(defaults.height);
    if (wRef.current) wRef.current.value = String(defaults.width);
    if (hRef.current) hRef.current.value = String(defaults.height);
    onChange({ width: defaults.width, height: defaults.height });
  }, [defaults, onChange]);

  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = gripRef.current;
      if (!el) return;
      el.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = w;
      const startH = h;
      const minW = WORKER_SIZE_LIMITS.minWidth;
      const maxW = WORKER_SIZE_LIMITS.maxWidth;
      const minH = WORKER_SIZE_LIMITS.minHeight;
      const maxH = WORKER_SIZE_LIMITS.maxHeight;

      const onMove = (ev: PointerEvent) => {
        const nextW = clamp(snap10(startW + (ev.clientX - startX) / SCALE), minW, maxW);
        const nextH = clamp(snap10(startH + (ev.clientY - startY) / SCALE), minH, maxH);
        setW(nextW);
        setH(nextH);
        el.title = `${nextW} × ${nextH}`;
        if (wRef.current) wRef.current.value = String(nextW);
        if (hRef.current) hRef.current.value = String(nextH);
      };

      const onUp = () => {
        el.releasePointerCapture(e.pointerId);
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onUp);
        onChange({ width: liveRef.current.w, height: liveRef.current.h });
      };

      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onUp);
    },
    [w, h, onChange]
  );

  const previewW = Math.max(60, w * SCALE);
  const previewH = Math.max(60, h * SCALE);
  const blurW = () => {
    const v = wRef.current?.value;
    if (v) commit('width', v);
  };
  const blurH = () => {
    const v = hRef.current?.value;
    if (v) commit('height', v);
  };

  return (
    <div className="ap-ws-control">
      <div className="ap-ws-preview" style={{ width: previewW, height: previewH }}>
        <div className="ap-ws-titlebar">
          <span className="ap-ws-dot" />
          <span className="ap-ws-dot" />
          <span className="ap-ws-dot" />
          <span className="ap-ws-title">{label}</span>
        </div>
        <div className="ap-ws-body">{w} × {h}</div>
        <div
          ref={gripRef}
          className="ap-ws-grip"
          title={`${w} × ${h}`}
          onPointerDown={startResize}
        />
      </div>
      <div className="ap-ws-inputs">
        <label>
          W{' '}
          <input
            ref={wRef}
            type="number"
            min={WORKER_SIZE_LIMITS.minWidth}
            max={WORKER_SIZE_LIMITS.maxWidth}
            defaultValue={w}
            onBlur={blurW}
            onKeyDown={(e) => e.key === 'Enter' && blurW()}
          />
        </label>
        <label>
          H{' '}
          <input
            ref={hRef}
            type="number"
            min={WORKER_SIZE_LIMITS.minHeight}
            max={WORKER_SIZE_LIMITS.maxHeight}
            defaultValue={h}
            onBlur={blurH}
            onKeyDown={(e) => e.key === 'Enter' && blurH()}
          />
        </label>
        <Button variant="ghost" onClick={reset} title="Reset to defaults">
          <RotateCcw size={12} />
        </Button>
      </div>
    </div>
  );
}

/* ---------- General ---------- */

function KeepAwakeControl({ keepAwake }: { keepAwake: KeepAwakeState | null }) {
  const [custom, setCustom] = useState('30');
  const supported = Boolean(keepAwake?.supported);
  const endsAt = keepAwake?.endsAt ?? null;
  const now = useNow(Boolean(endsAt));
  const active = supported && endsAt != null && endsAt > now;
  const remaining = active ? Math.max(0, endsAt - now) : 0;

  const presets = [30, 60, 120, 240];
  const start = (minutes: number) => {
    if (!supported) return;
    const m = Math.min(MAX_KEEP_AWAKE_MINUTES, Math.max(1, Math.round(minutes)));
    vscodeApi.postMessage({ type: 'keepAwake:start', minutes: m });
    setCustom(String(m));
  };

  return (
    <SettingsGroup title="Keep awake">
      <SettingsRow
        title="Keep this Mac awake"
        description="Stops the Mac from sleeping (uses macOS caffeinate, no password). Turns itself off when the time is up or VS Code closes."
        control={
          !supported ? (
            <span className="ap-set-muted">Only available on macOS</span>
          ) : (
            <div className="ap-keepawake-controls">
              <div className="ap-keepawake-presets">
                {presets.map((m) => (
                  <Button key={m} onClick={() => start(m)} disabled={active}>
                    {m === 60 ? '1h' : m === 120 ? '2h' : m === 240 ? '4h' : `${m}m`}
                  </Button>
                ))}
              </div>
              <div className="ap-keepawake-custom">
                <input
                  type="number"
                  min="1"
                  max={String(MAX_KEEP_AWAKE_MINUTES)}
                  value={custom}
                  onChange={(e) => setCustom(e.target.value.replace(/\D/g, ''))}
                  disabled={active}
                />
                <Button onClick={() => start(Number(custom) || 30)} disabled={active || !custom}>
                  Start
                </Button>
              </div>
              {active ? (
                <div className="ap-keepawake-active">
                  <span>Awake for another {formatClock(remaining)}</span>
                  <Button variant="danger" onClick={() => vscodeApi.postMessage({ type: 'keepAwake:stop' })}>
                    Stop
                  </Button>
                </div>
              ) : null}
            </div>
          )
        }
      />
    </SettingsGroup>
  );
}

export function GeneralPage({
  state,
  agents,
  keepAwake,
}: { state: SettingsState | null; agents: AgentStatus[] | null; keepAwake: KeepAwakeState | null }) {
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

      <SettingsGroup title="Terminal card sizes">
        {(installed.length ? installed : (agents ?? [])).map((agent) => {
          // An extension host still running an older build may send settings without
          // cardSizes (or without this CLI), so fall back instead of crashing the page.
          const defaults = state.defaults.cardSizes?.[agent.id] ?? DEFAULT_CARD_SIZE;
          const size = settings.cardSizes?.[agent.id] ?? defaults;
          return (
            <SettingsRow
              key={agent.id}
              title={agent.displayName}
              description={`Every new ${agent.displayName} card opens at this size: orchestrator, worker or its own subagent. You can still resize a card on the canvas; that changes only that card.`}
              control={
                <CardSizeControl
                  key={`${size.width}x${size.height}`}
                  label={agent.displayName}
                  width={size.width}
                  height={size.height}
                  defaults={defaults}
                  onChange={(next) => update({ cardSizes: { ...(settings.cardSizes ?? {}), [agent.id]: next } as AgentPoolSettings['cardSizes'] })}
                />
              }
            />
          );
        })}
      </SettingsGroup>

      <KeepAwakeControl keepAwake={keepAwake} />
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
