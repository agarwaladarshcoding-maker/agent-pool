import React, { useEffect, useRef, useState } from 'react';
import { Send, Sparkles } from 'lucide-react';
import type { MapAgentRecord } from './MapView';
import type { AgentStatus } from './NewChatForm';

interface SendBarProps {
  agents: MapAgentRecord[];
  allowedWorkers: AgentStatus['id'][];
  onSend: (targetNodeId: string, text: string) => void;
}

export function SendBar({
  agents,
  allowedWorkers,
  onSend,
}: SendBarProps): React.ReactElement {
  const [targetId, setTargetId] = useState<string>('');
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (agents.length === 0) {
      setTargetId('');
      return;
    }
    if (!agents.some((a) => a.id === targetId)) {
      const orch = agents.find((a) => a.role === 'orchestrator') ?? agents[0];
      setTargetId(orch.id);
    }
  }, [agents, targetId]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !targetId) return;
    onSend(targetId, trimmed);
    setText('');
  };

  const prefillDelegate = (workerId: AgentStatus['id']) => {
    const orch = agents.find((a) => a.role === 'orchestrator');
    if (orch) {
      setTargetId(orch.id);
    }
    setText(`Ask ${workerId} to `);
    inputRef.current?.focus();
  };

  return (
    <form className="ap-sendbar" onSubmit={handleSubmit}>
      <div className="ap-sendbar-targets">
        {agents.length === 0 ? (
          <span className="ap-sendbar-empty">No active target</span>
        ) : (
          agents.map((a) => (
            <button
              key={a.id}
              type="button"
              className={`ap-sendbar-chip ${targetId === a.id ? 'ap-sendbar-chip-active' : ''}`}
              onClick={() => setTargetId(a.id)}
            >
              <span
                className={`ap-chip-dot ${a.role === 'orchestrator' ? 'ap-chip-dot-orch' : 'ap-chip-dot-worker'}`}
              />
              <span>{a.role === 'orchestrator' ? a.title : `${a.title} (worker)`}</span>
            </button>
          ))
        )}
      </div>

      {allowedWorkers.length > 0 && agents.length > 0 ? (
        <div className="ap-quick-tools">
          {allowedWorkers.map((wId) => (
            <button
              key={wId}
              type="button"
              className="ap-quick-tool-btn"
              title={`Prefill a prompt delegating to ${wId}`}
              onClick={() => prefillDelegate(wId)}
            >
              <Sparkles size={11} />
              <span>Ask {wId}</span>
            </button>
          ))}
        </div>
      ) : null}

      <input
        ref={inputRef}
        type="text"
        className="ap-sendbar-input"
        placeholder={
          agents.length > 0
            ? 'Send command or message to selected terminal...'
            : 'Start a session to send messages...'
        }
        disabled={agents.length === 0}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />

      <button
        type="submit"
        className="ap-sendbar-btn"
        disabled={agents.length === 0 || !text.trim()}
      >
        <Send size={13} />
        <span>Send</span>
      </button>
    </form>
  );
}
