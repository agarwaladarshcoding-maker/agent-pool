import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  SquareTerminal,
  X,
} from 'lucide-react';
import { subscribeTerminal, vscodeApi } from '../terminalBus';
import type { AgentStatus } from '../../protocol';
import type { ProviderAuthState } from '../types';
import { Button, Select } from './primitives';

type Flow = NonNullable<ProviderAuthState['flow']>;

const STATUS_LABEL: Record<ProviderAuthState['status'], string> = {
  checking: 'Checking…',
  signedIn: 'Signed in',
  ready: 'Ready',
  signedOut: 'Signed out',
  unknown: 'Status unknown',
  notInstalled: 'Not installed',
  error: 'Check failed',
};

const send = (msg: Parameters<typeof vscodeApi.postMessage>[0]) => vscodeApi.postMessage(msg);

function formatDate(iso?: string): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatIn(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms)) return undefined;
  if (ms <= 0) return 'resets now';
  const h = Math.floor(ms / 3_600_000);
  if (h >= 48) return `resets in ${Math.round(h / 24)}d`;
  if (h >= 1) return `resets in ${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
  return `resets in ${Math.max(1, Math.round(ms / 60_000))}m`;
}

/** Hides an email until clicked (after T3 Code's RedactedSensitiveText). */
function Redacted({ value }: { value: string }) {
  const [shown, setShown] = useState(false);
  const [user, domain] = value.split('@');
  const masked = domain ? `${user.slice(0, 1)}•••@${domain}` : `${value.slice(0, 1)}•••`;
  return (
    <button
      type="button"
      className="ap-set-redacted"
      onClick={() => setShown((v) => !v)}
      aria-label={shown ? 'Hide' : 'Reveal'}
      title={shown ? 'Click to hide' : 'Click to reveal'}
    >
      {shown ? value : masked}
    </button>
  );
}

/** The CLI's own login, live: the user can see it work and answer its prompts. */
function AuthTerminal({ terminalId }: { terminalId: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      lineHeight: 1.2,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      theme: { background: '#0c0c12', foreground: '#ececf1', cursor: '#7c66dc', selectionBackground: 'rgba(110, 86, 207, 0.32)' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    const resize = () => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        fit.fit();
        send({ type: 'pty:resize', id: terminalId, cols: term.cols, rows: term.rows });
      } catch {
        // teardown
      }
    };
    resize();
    const input = term.onData((data) => send({ type: 'pty:write', id: terminalId, data }));
    const unsub = subscribeTerminal(terminalId, {
      onData: (d) => term.write(d),
      onExit: (code) => term.write(`\r\n\x1b[90m[exited with code ${code}]\x1b[0m\r\n`),
    });
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      unsub();
      input.dispose();
      term.dispose();
    };
  }, [terminalId]);

  return <div ref={ref} className="ap-prov-term" onMouseDown={() => termRef.current?.focus()} />;
}

function FlowPanel({ auth, flow }: { auth: ProviderAuthState; flow: Flow }) {
  const [code, setCode] = useState('');
  const [showTerm, setShowTerm] = useState(true);
  const running = flow.phase === 'starting' || flow.phase === 'waiting' || flow.phase === 'verifying';
  const id = auth.id;

  useEffect(() => setCode(''), [flow.terminalId]);

  return (
    <div className={`ap-prov-flow ap-prov-flow-${flow.phase}`}>
      <div className="ap-prov-flow-head">
        {running ? (
          <Loader2 size={14} className="ap-spin" />
        ) : flow.phase === 'succeeded' ? (
          <Check size={14} />
        ) : (
          <X size={14} />
        )}
        <span className="ap-prov-flow-msg" role="status">
          {flow.message}
        </span>
        <Button variant="ghost" onClick={() => send({ type: 'provider:cancel', id })}>
          {running ? 'Cancel' : 'Dismiss'}
        </Button>
      </div>

      {running && flow.userCode ? (
        <div className="ap-prov-code">
          <span className="ap-prov-code-label">Code</span>
          <span className="ap-prov-code-value">{flow.userCode}</span>
          <Button variant="ghost" title="Copy code" aria-label="Copy code" onClick={() => send({ type: 'provider:copy', id, what: 'code' })}>
            <Copy size={13} />
          </Button>
        </div>
      ) : null}

      {running && flow.url ? (
        <div className="ap-prov-flow-actions">
          <Button variant="primary" onClick={() => send({ type: 'provider:openUrl', id })}>
            <ExternalLink size={13} /> Open sign-in page
          </Button>
          <Button onClick={() => send({ type: 'provider:copy', id, what: 'url' })}>
            <Copy size={13} /> Copy link
          </Button>
          <span className="ap-prov-url" title={flow.url}>
            {flow.url}
          </span>
        </div>
      ) : null}

      {running && flow.needsCode ? (
        <form
          className="ap-prov-paste"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) send({ type: 'provider:submitCode', id, code: code.trim() });
          }}
        >
          <KeyRound size={13} />
          <input
            className="ap-prov-input"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Paste the code from the browser"
            autoComplete="off"
            spellCheck={false}
            aria-label="Code from the browser"
          />
          <Button variant="primary" type="submit" disabled={!code.trim()}>
            Submit
          </Button>
        </form>
      ) : null}

      <button type="button" className="ap-prov-toggle" onClick={() => setShowTerm((v) => !v)} aria-expanded={showTerm}>
        {showTerm ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <SquareTerminal size={12} /> CLI output {running ? '· type here if it asks you something' : ''}
      </button>
      {showTerm ? <AuthTerminal terminalId={flow.terminalId} /> : null}
    </div>
  );
}

function formatAgo(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function HealthSection({ auth, disabled }: { auth: ProviderAuthState; disabled: boolean }) {
  const { health } = auth;
  const live = health.lastLive;
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  return (
    <Section label="Health">
      <div className="ap-prov-health">
        <div className="ap-prov-health-row">
          <span className={`ap-prov-health-state ${live ? (live.ok ? 'ap-ok' : 'ap-bad') : ''}`}>
            {health.running ? (
              <>
                <Loader2 size={12} className="ap-spin" /> Sending a test request…
              </>
            ) : live ? (
              live.ok ? 'Working' : 'Failing'
            ) : (
              'No live check yet'
            )}
          </span>
          {live && !health.running ? (
            <span className="ap-prov-muted">
              {[`${(live.latencyMs / 1000).toFixed(1)}s`, live.model, formatAgo(live.at)].filter(Boolean).join(' · ')}
            </span>
          ) : null}
          <span className="ap-prov-health-spacer" />
          {health.history.length ? (
            <span className="ap-prov-health-dots" aria-label="Recent checks, oldest first">
              {health.history.map((h) => (
                <span
                  key={h.at}
                  className={`ap-prov-health-dot ${h.ok ? 'ap-ok' : 'ap-bad'} ${h.live ? 'ap-prov-health-dot-live' : ''}`}
                  title={`${new Date(h.at).toLocaleTimeString()} · ${h.live ? 'test request' : 'sign-in check'} · ${h.ok ? 'OK' : 'failed'}`}
                />
              ))}
            </span>
          ) : null}
          <Button disabled={disabled || health.running} onClick={() => send({ type: 'provider:healthCheck', id: auth.id })}>
            <Activity size={13} /> Check now
          </Button>
        </div>
        {live && !live.ok && !health.running ? <div className="ap-prov-detail">{live.message}</div> : null}
        {auth.cooldowns
          .filter((c) => c.until > Date.now())
          .map((c) => (
            <div key={c.model} className="ap-prov-detail">
              Resting: <code>{c.model || 'default model'}</code> hit a {c.reason} {formatAgo(c.since)}. Left out of the
              model pool until a re-check passes.
            </div>
          ))}
        <div className="ap-prov-muted">
          {health.nextAt ? `Next automatic check ${new Date(health.nextAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. ` : 'Automatic checks are off. '}
          Check now sends one tiny request through the CLI.
        </div>
      </div>
    </Section>
  );
}

const compact = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n));

const money = (usd: number) => (usd === 0 ? '$0' : usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`);

/** Tokens and cost per model over the report's window, most used first. */
function TokenUsageSection({ report }: { report: NonNullable<ProviderAuthState['tokenUsage']> }) {
  const [all, setAll] = useState(false);
  const rows = all ? report.models : report.models.slice(0, 5);
  const showCost = report.models.some((m) => m.costUsd !== undefined);
  return (
    <Section label={`Usage · ${report.days} days`}>
      {report.models.length === 0 ? (
        <div className="ap-prov-muted">No model calls in the last {report.days} days.</div>
      ) : (
        <table className="ap-prov-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>{report.unit === 'sessions' ? 'Sessions' : report.unit === 'messages' ? 'Messages' : 'Calls'}</th>
              <th>Input</th>
              <th>Output</th>
              <th title="Tokens read from the prompt cache">Cached</th>
              {showCost ? <th>Cost</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.model}>
                <td className="ap-prov-table-model" title={m.model}>
                  {m.model}
                </td>
                <td>{compact(m.count)}</td>
                <td>{compact(m.input)}</td>
                <td>{compact(m.output)}</td>
                <td>{compact(m.cacheRead)}</td>
                {showCost ? <td>{m.costUsd === undefined ? '–' : money(m.costUsd)}</td> : null}
              </tr>
            ))}
          </tbody>
          {showCost && report.costUsd !== undefined ? (
            <tfoot>
              <tr>
                <td colSpan={5}>Total</td>
                <td>{money(report.costUsd)}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      )}
      {report.models.length > 5 ? (
        <button type="button" className="ap-prov-more" onClick={() => setAll((v) => !v)}>
          {all ? 'Show less' : `Show all ${report.models.length} models`}
        </button>
      ) : null}
      <div className="ap-prov-muted">{report.costNote}</div>
    </Section>
  );
}

function ModelChip({ m }: { m: ProviderAuthState['models'][number] }) {
  const facts = [
    m.group ? `${m.group}/${m.id}` : m.id,
    m.free === true ? 'free' : m.free === false ? 'paid' : undefined,
    m.context ? `${Math.round(m.context / 1000)}k context` : undefined,
    m.reasoning ? 'reasoning' : undefined,
    m.vision ? 'images' : undefined,
  ].filter(Boolean);
  return (
    <span className={`ap-prov-chip ${m.free ? 'ap-prov-chip-free' : ''}`} title={facts.join(' · ')}>
      {m.label ?? m.id}
      {m.free ? <span className="ap-prov-chip-badge">free</span> : null}
    </span>
  );
}

function ModelList({ models }: { models: ProviderAuthState['models'] }) {
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => {
    const map = new Map<string, ProviderAuthState['models']>();
    for (const m of models) {
      const key = m.group ?? '';
      map.set(key, [...(map.get(key) ?? []), m]);
    }
    return [...map.entries()];
  }, [models]);
  const preview = models.slice(0, 6);

  return (
    <div className="ap-prov-models">
      {open ? (
        groups.map(([group, list]) => (
          <div key={group} className="ap-prov-model-group">
            {group ? <div className="ap-prov-model-group-name">{group}</div> : null}
            <div className="ap-prov-chips">
              {list.map((m) => (
                <ModelChip key={`${group}/${m.id}`} m={m} />
              ))}
            </div>
          </div>
        ))
      ) : (
        <div className="ap-prov-chips">
          {preview.map((m) => (
            <ModelChip key={`${m.group}/${m.id}`} m={m} />
          ))}
        </div>
      )}
      {models.length > preview.length || groups.length > 1 ? (
        <button type="button" className="ap-prov-more" onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : `Show all ${models.length}${groups.length > 1 ? ` across ${groups.length} providers` : ''}`}
        </button>
      ) : null}
    </div>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="ap-prov-section">
      <div className="ap-prov-section-label">{label}</div>
      <div className="ap-prov-section-body">{children}</div>
    </div>
  );
}

export function ProviderCard({ agent, auth }: { agent?: AgentStatus; auth: ProviderAuthState }) {
  const [method, setMethod] = useState(auth.signInMethods[0]?.id ?? 'default');
  const recheck = () => send({ type: 'provider:recheck', id: auth.id });
  const installed = auth.status !== 'notInstalled' && agent?.installed !== false;
  const flowRunning = Boolean(auth.flow && ['starting', 'waiting', 'verifying'].includes(auth.flow.phase));
  const busy = flowRunning || auth.status === 'checking';
  const account = auth.account;
  const signedIn = auth.status === 'signedIn';
  const multiCredential = auth.id === 'opencode' || auth.id === 'cline';
  const who = account?.name ?? account?.email;
  const meta = [account?.plan, account?.method, account?.org].filter(Boolean) as string[];
  const expires = formatDate(account?.expiresAt);

  return (
    <section className="ap-prov-card">
      <header className="ap-prov-head">
        <div className="ap-prov-title">
          <span className="ap-prov-name">{auth.displayName}</span>
          {agent?.version ? <span className="ap-prov-version">{agent.version.replace(/\s*\(.*\)$/, '')}</span> : null}
        </div>
        <span className={`ap-set-pill ap-set-pill-${auth.status}`}>{STATUS_LABEL[auth.status]}</span>
        <Button
          variant="ghost"
          aria-label={`Re-check ${auth.displayName}`}
          title="Re-check"
          disabled={auth.status === 'checking'}
          onClick={recheck}
        >
          <RefreshCw size={13} className={auth.status === 'checking' ? 'ap-spin' : undefined} />
        </Button>
      </header>

      {!installed ? (
        <div className="ap-prov-body">
          <p className="ap-prov-detail">
            <code>{auth.id}</code> was not found on your PATH. Install it, then re-check.
          </p>
        </div>
      ) : (
        <div className="ap-prov-body">
          <div className="ap-prov-account">
            <div className={`ap-prov-avatar ${signedIn ? 'ap-prov-avatar-on' : ''}`} aria-hidden>
              {(who ?? auth.displayName).slice(0, 1).toUpperCase()}
            </div>
            <div className="ap-prov-account-text">
              <div className="ap-prov-who">
                {who ? (
                  <>
                    {account?.name ? account.name : <Redacted value={account!.email!} />}
                    {account?.name && account.email ? (
                      <span className="ap-prov-email">
                        <Redacted value={account.email} />
                      </span>
                    ) : null}
                  </>
                ) : signedIn ? (
                  multiCredential ? 'Providers connected' : 'Signed in'
                ) : auth.status === 'ready' ? (
                  'No account needed'
                ) : auth.status === 'checking' ? (
                  'Checking…'
                ) : (
                  'Not signed in'
                )}
              </div>
              {meta.length || expires || account?.tier ? (
                <div className="ap-prov-meta">
                  {account?.tier ? (
                    <span className={`ap-prov-tier ap-prov-tier-${account.tier}`}>{account.tier === 'paid' ? 'Paid' : 'Free'}</span>
                  ) : null}
                  {meta.map((m) => (
                    <span key={m} className="ap-prov-tag">
                      {m}
                    </span>
                  ))}
                  {expires ? <span className="ap-prov-muted">Sign-in valid until {expires}</span> : null}
                </div>
              ) : null}
              {auth.detail ? <div className="ap-prov-detail">{auth.detail}</div> : null}
            </div>
            <div className="ap-prov-actions">
              {auth.signInMethods.length > 1 && !signedIn ? (
                <Select value={method} onChange={setMethod} options={auth.signInMethods.map((m) => ({ value: m.id, label: m.label }))} />
              ) : null}
              <Button
                variant={signedIn && !multiCredential ? 'default' : 'primary'}
                disabled={busy}
                onClick={() => send({ type: 'provider:signIn', id: auth.id, method })}
              >
                <LogIn size={13} />
                {multiCredential && (signedIn || auth.status === 'ready') ? 'Add provider' : signedIn ? 'Switch account' : 'Sign in'}
              </Button>
              {auth.canSignOut && (signedIn || auth.status === 'unknown') ? (
                <Button disabled={busy} onClick={() => send({ type: 'provider:signOut', id: auth.id })}>
                  <LogOut size={13} /> {auth.id === 'opencode' ? 'Remove…' : 'Sign out'}
                </Button>
              ) : null}
            </div>
          </div>

          {auth.flow ? <FlowPanel auth={auth} flow={auth.flow} /> : null}

          {auth.status !== 'checking' || auth.health.lastLive ? <HealthSection auth={auth} disabled={flowRunning} /> : null}

          {auth.usage.length ? (
            <Section label="Quota">
              <div className="ap-prov-usage">
                {auth.usage.map((u) => (
                  <div key={u.label} className="ap-prov-usage-row">
                    <span className="ap-prov-usage-label">{u.label}</span>
                    <div className="ap-prov-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(u.remaining * 100)} aria-label={`${u.label} remaining`}>
                      <div
                        className={`ap-prov-bar-fill ${u.remaining < 0.15 ? 'ap-prov-bar-low' : ''}`}
                        style={{ width: `${Math.round(u.remaining * 100)}%` }}
                      />
                    </div>
                    <span className="ap-prov-usage-val">{Math.round(u.remaining * 100)}% left</span>
                    <span className="ap-prov-muted">{formatIn(u.resetsAt)}</span>
                  </div>
                ))}
              </div>
            </Section>
          ) : null}

          {auth.tokenUsage ? <TokenUsageSection report={auth.tokenUsage} /> : null}

          {auth.credentials?.length ? (
            <Section label={auth.id === 'opencode' ? 'Credentials' : 'Providers'}>
              <div className="ap-prov-creds">
                {auth.credentials.map((c) => (
                  <div key={c.label} className="ap-prov-cred">
                    <span className="ap-prov-dot" />
                    <span>{c.label}</span>
                    <span className="ap-prov-tag">{c.kind}</span>
                  </div>
                ))}
              </div>
            </Section>
          ) : null}

          {auth.models.length ? (
            <Section label={`Models · ${auth.models.length}`}>
              <ModelList models={auth.models} />
            </Section>
          ) : null}

          <div className="ap-prov-footnote">{auth.authKind}</div>
        </div>
      )}
    </section>
  );
}
