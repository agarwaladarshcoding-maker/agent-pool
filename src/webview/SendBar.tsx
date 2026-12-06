import React, { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import type { MapAgentRecord } from './MapView';

interface SendBarProps {
  agents: MapAgentRecord[];
  onSend: (targetNodeId: string, text: string) => void;
}

export function SendBar({ agents, onSend }: SendBarProps): React.ReactElement {
  const [targetId, setTargetId] = useState<string>('');
  const [text, setText] = useState('');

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

  return (
    <form className="ap-sendbar" onSubmit={handleSubmit}>
      <div className="ap-sendbar-target">
        <span className="ap-sendbar-label">Send to:</span>
        <select
          className="ap-sendbar-select"
          value={targetId}
          disabled={agents.length === 0}
          onChange={(e) => setTargetId(e.target.value)}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.role === 'orchestrator' ? `Orchestrator (${a.title})` : a.title}
            </option>
          ))}
        </select>
      </div>

      <div className="ap-sendbar-chips">
        {agents.map((a) => (
          <button
            key={a.id}
            type="button"
            className={`ap-sendbar-chip ${targetId === a.id ? 'ap-sendbar-chip-active' : ''}`}
            onClick={() => setTargetId(a.id)}
          >
            {a.role === 'orchestrator' ? 'Orchestrator' : a.title}
          </button>
        ))}
      </div>

      <input
        type="text"
        className="ap-sendbar-input"
        placeholder={agents.length > 0 ? 'Type a message to send...' : 'Start a chat to send messages...'}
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
