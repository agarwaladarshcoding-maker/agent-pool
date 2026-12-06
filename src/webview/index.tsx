import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  MarkerType,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
} from '@xyflow/react';
import { CanvasApp } from './CanvasApp';
import { NewChatForm, type AgentStatus } from './NewChatForm';
import { clearTerminalBuffer, dispatchPtyEvent, vscodeApi } from './terminalBus';
import './styles.css';

interface NodeAddedMsg {
  type: 'node:add';
  node: {
    id: string;
    title: string;
    role: 'orchestrator' | 'worker';
    x: number;
    y: number;
    parentId?: string;
  };
}

interface NodeRemovedMsg {
  type: 'node:remove';
  id: string;
}

type WebviewInbound =
  | { type: 'agents:list'; agents: AgentStatus[] }
  | NodeAddedMsg
  | NodeRemovedMsg
  | { type: 'pty:data'; id: string; data: string }
  | { type: 'pty:exit'; id: string; exitCode: number };

function App(): React.ReactElement {
  const [agents, setAgents] = useState<AgentStatus[] | null>(null);
  const [started, setStarted] = useState(false);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    const onMessage = (event: MessageEvent<WebviewInbound>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'agents:list') {
        setAgents(msg.agents);
      } else if (msg.type === 'node:add') {
        const { id, title, role, x, y, parentId } = msg.node;
        setNodes((prev) => [
          ...prev,
          {
            id,
            type: 'terminal',
            position: { x, y },
            width: 560,
            height: 340,
            dragHandle: '.terminal-drag-handle',
            data: { id, title, role },
          },
        ]);
        if (parentId) {
          setEdges((prev) => [
            ...prev,
            {
              id: `edge-${parentId}-${id}`,
              source: parentId,
              target: id,
              animated: true,
              markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' },
              style: { stroke: '#10b981', strokeWidth: 2 },
            },
          ]);
        }
      } else if (msg.type === 'node:remove') {
        clearTerminalBuffer(msg.id);
        setNodes((prev) => prev.filter((n) => n.id !== msg.id));
        setEdges((prev) => prev.filter((e) => e.source !== msg.id && e.target !== msg.id));
      } else if (msg.type === 'pty:data' || msg.type === 'pty:exit') {
        dispatchPtyEvent(msg);
      }
    };

    window.addEventListener('message', onMessage);
    vscodeApi.postMessage({ type: 'webview:ready' });
    return () => window.removeEventListener('message', onMessage);
  }, [setNodes, setEdges]);

  const handleStart = (
    orchestratorId: AgentStatus['id'],
    allowedWorkers: AgentStatus['id'][]
  ) => {
    setStarted(true);
    vscodeApi.postMessage({
      type: 'chat:start',
      orchestratorId,
      allowedWorkers,
    });
  };

  if (!started) {
    return <NewChatForm agents={agents} onStart={handleStart} />;
  }

  return (
    <CanvasApp
      nodes={nodes}
      edges={edges}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
    />
  );
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}
createRoot(rootEl).render(<App />);
