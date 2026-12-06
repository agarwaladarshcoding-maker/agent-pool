import React, { useEffect, useState } from 'react';

export interface AgentStatus {
  id: 'claude' | 'agy' | 'opencode';
  displayName: string;
  installed: boolean;
  version: string | null;
  orchestratorOnly: boolean;
}

interface NewChatFormProps {
  agents: AgentStatus[] | null;
  onStart: (orchestratorId: AgentStatus['id'], allowedWorkers: AgentStatus['id'][]) => void;
  onCancel?: () => void;
}

export function NewChatForm({ agents, onStart, onCancel }: NewChatFormProps): React.ReactElement {
  const [orchestratorId, setOrchestratorId] = useState<AgentStatus['id'] | ''>('');
  const [allowedWorkers, setAllowedWorkers] = useState<Set<AgentStatus['id']>>(new Set());

  useEffect(() => {
    if (!agents) return;
    const firstInstalled = agents.find((a) => a.installed);
    if (firstInstalled && !orchestratorId) {
      setOrchestratorId(firstInstalled.id);
    }
  }, [agents, orchestratorId]);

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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!orchestratorId) return;
    onStart(orchestratorId, Array.from(allowedWorkers));
  };

  return (
    <div className="ap-form-backdrop">
      <form className="ap-form-card" onSubmit={handleSubmit}>
        <div className="ap-form-header">
          <h1 className="ap-form-title">Agent Pool: New Chat</h1>
          {onCancel ? (
            <button type="button" className="ap-form-cancel-x" onClick={onCancel}>
              ×
            </button>
          ) : null}
        </div>
        {!agents ? (
          <div className="ap-form-loading">Checking installed agents...</div>
        ) : (
          <>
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
                      className={`ap-checkbox-item ${disabled ? 'ap-disabled' : ''}`}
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
              <button
                type="submit"
                className="ap-submit-btn"
                disabled={!orchestratorId}
              >
                Start Chat
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
