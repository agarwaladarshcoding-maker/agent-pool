import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, X } from 'lucide-react';

export interface AgentStatus {
  id: 'claude' | 'agy' | 'opencode' | 'cline' | 'muse';
  displayName: string;
  installed: boolean;
  version: string | null;
  orchestratorOnly: boolean;
}

interface NewChatFormProps {
  agents: AgentStatus[] | null;
  workspaceName: string;
  /** From settings; empty means the first installed agent. */
  defaultOrchestrator: AgentStatus['id'] | '';
  defaultWorkers: AgentStatus['id'][];
  onStart: (
    orchestratorId: AgentStatus['id'],
    allowedWorkers: AgentStatus['id'][],
    initialPrompt: string
  ) => void;
  onCancel?: () => void;
}

export function NewChatForm({
  agents,
  workspaceName,
  defaultOrchestrator,
  defaultWorkers,
  onStart,
  onCancel,
}: NewChatFormProps): React.ReactElement {
  const [orchestratorId, setOrchestratorId] = useState<AgentStatus['id'] | ''>('');
  const [allowedWorkers, setAllowedWorkers] = useState<Set<AgentStatus['id']>>(new Set());
  const [prompt, setPrompt] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  // Apply the saved defaults once, as soon as we know which agents are installed.
  const defaultsApplied = useRef(false);
  useEffect(() => {
    if (!agents || defaultsApplied.current) return;
    defaultsApplied.current = true;
    const installed = (id: string) => agents.some((a) => a.id === id && a.installed);
    const orch = defaultOrchestrator && installed(defaultOrchestrator)
      ? defaultOrchestrator
      : agents.find((a) => a.installed)?.id;
    if (orch) setOrchestratorId(orch);
    setAllowedWorkers(
      new Set(
        defaultWorkers.filter((id) =>
          agents.some((a) => a.id === id && a.installed && !a.orchestratorOnly)
        )
      )
    );
  }, [agents, defaultOrchestrator, defaultWorkers]);

  useEffect(() => {
    if (!onCancel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const toggleWorker = (id: AgentStatus['id']) => {
    setAllowedWorkers((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const submitForm = () => {
    if (!orchestratorId) return;
    onStart(orchestratorId, Array.from(allowedWorkers), prompt.trim());
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitForm();
  };

  return (
    <div className="ap-form-backdrop" onClick={onCancel}>
      <form
        className="ap-form-card"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ap-form-header">
          <div className="ap-form-heading-group">
            <h1 className="ap-form-title">New Session</h1>
            <span className="ap-form-ws-badge">{workspaceName}</span>
          </div>
          {onCancel ? (
            <button
              type="button"
              className="ap-form-cancel-x"
              onClick={onCancel}
              aria-label="Close new session dialog"
            >
              <X size={15} />
            </button>
          ) : null}
        </div>

        {!agents ? (
          <div className="ap-form-loading">Checking installed agents...</div>
        ) : (
          <>
            <div className="ap-composer-box">
              <textarea
                ref={textareaRef}
                className="ap-composer-textarea"
                rows={3}
                placeholder="Ask anything or describe a task for the orchestrator (optional)..."
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitForm();
                  }
                }}
              />
              <div className="ap-composer-footer">
                <span className="ap-composer-hint">
                  Enter to start · Shift+Enter for new line
                </span>
                <button
                  type="submit"
                  className="ap-composer-send"
                  disabled={!orchestratorId}
                  title="Start session"
                >
                  <ArrowUp size={14} />
                </button>
              </div>
            </div>

            <div className="ap-field">
              <label className="ap-label" htmlFor="orchestrator-select">
                Orchestrator
              </label>
              <select
                id="orchestrator-select"
                className="ap-select"
                value={orchestratorId}
                onChange={(e) => setOrchestratorId(e.target.value as AgentStatus['id'])}
              >
                {!orchestratorId && <option value="">No installed agent found</option>}
                {agents.map((agent) => (
                  <option
                    key={agent.id}
                    value={agent.id}
                    disabled={!agent.installed}
                    className={!agent.installed ? 'ap-option-disabled' : undefined}
                  >
                    {agent.displayName} ({agent.id})
                    {agent.installed
                      ? agent.version
                        ? ` — ${agent.version}`
                        : ''
                      : ' (not installed)'}
                  </option>
                ))}
              </select>
            </div>

            <div className="ap-field">
              <div className="ap-label">Allowed Workers</div>
              <div className="ap-checkbox-list">
                {agents.map((agent) => {
                  const disabled = !agent.installed || agent.orchestratorOnly;
                  const checked = allowedWorkers.has(agent.id);
                  return (
                    <label
                      key={agent.id}
                      className={`ap-checkbox-item ${disabled ? 'ap-disabled' : ''} ${checked ? 'ap-checkbox-checked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={checked}
                        onChange={() => toggleWorker(agent.id)}
                      />
                      <span className="ap-checkbox-name">
                        {agent.displayName} <span className="ap-muted">({agent.id})</span>
                      </span>
                      <span className="ap-checkbox-meta">
                        {!agent.installed
                          ? 'not installed'
                          : agent.orchestratorOnly
                            ? 'orchestrator only'
                            : agent.version || 'installed'}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="ap-form-actions">
              {onCancel ? (
                <button type="button" className="ap-cancel-btn" onClick={onCancel}>
                  Cancel
                </button>
              ) : null}
              <button type="submit" className="ap-submit-btn" disabled={!orchestratorId}>
                Start Session
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
