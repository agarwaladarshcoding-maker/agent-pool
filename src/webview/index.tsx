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
import { MapView, type MapAgentRecord } from './MapView';
import { NewChatForm, type AgentStatus } from './NewChatForm';
import { clearTerminalBuffer, dispatchPtyEvent, vscodeApi } from './terminalBus';
import './styles.css';

type ViewMode = 'cli' | 'map';

interface NodeAddedMsg {
  type: 'node:add';
  node: {
    id: string;
    title: string;
    role: 'orchestrator' | 'worker';
    x: number;
    y: number;
    parentId?: string;
    startedAt?: number;
    task?: string;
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
  const [viewMode, setViewMode] = useState<ViewMode>('cli');
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [mapAgents, setMapAgents] = useState<MapAgentRecord[]>([]);
  const [completedWorkers, setCompletedWorkers] = useState(0);

  useEffect(() => {
    const onMessage = (event: MessageEvent<WebviewInbound>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'agents:list') {
        setAgents(msg.agents);
      } else if (msg.type === 'node:add') {
        const { id, title, role, x, y, parentId, startedAt, task } = msg.node;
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
        setMapAgents((prev) => [
          ...prev,
          {
            id,
            title,
            role,
            parentId,
            startedAt: startedAt ?? Date.now(),
            task,
          },
        ]);
      } else if (msg.type === 'node:remove') {
        clearTerminalBuffer(msg.id);
        setNodes((prev) => prev.filter((n) => n.id !== msg.id));
        setEdges((prev) => prev.filter((e) => e.source !== msg.id && e.target !== msg.id));
        setMapAgents((prev) => {
          const target = prev.find((a) => a.id === msg.id);
          if (target?.role === 'worker') {
            setCompletedWorkers((c) => c + 1);
          }
          return prev.filter((a) => a.id !== msg.id);
        });
      } else if (msg.type === 'pty:exit') {
        setMapAgents((prev) =>
          prev.map((a) => (a.id === msg.id ? { ...a, exitCode: msg.exitCode } : a))
        );
        dispatchPtyEvent(msg);
      } else if (msg.type === 'pty:data') {
        dispatchPtyEvent(msg);
      }
    };

    window.addEventListener('message', onMessage);
    vscodeApi.postMessage({ type: 'webview:ready' });
    return () => window.removeEventListener('message', onMessage);
  }, [setNodes, setEdges]);

  useEffect(() => {
    if (viewMode === 'cli') {
      window.dispatchEvent(new Event('resize'));
    }
  }, [viewMode]);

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

  const activeWorkerCount = mapAgents.filter((a) => a.role === 'worker').length;

  return (
    <div className="ap-shell">
      <header className="ap-topbar">
        <div className="ap-topbar-left">
          <span className="ap-topbar-title">Agent Pool</span>
          <span className="ap-topbar-summary">
            {activeWorkerCount === 0
              ? 'Orchestrator active · no subagents running'
              : `${activeWorkerCount} subagent${activeWorkerCount === 1 ? '' : 's'} running`}
          </span>
        </div>
        <div className="ap-view-switch" role="tablist" aria-label="View Mode">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'cli'}
            className={`ap-view-btn ${viewMode === 'cli' ? 'ap-view-btn-active' : ''}`}
            onClick={() => setViewMode('cli')}
          >
            CLI View
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'map'}
            className={`ap-view-btn ${viewMode === 'map' ? 'ap-view-btn-active' : ''}`}
            onClick={() => setViewMode('map')}
          >
            Map View
          </button>
        </div>
      </header>

      <main className="ap-main">
        <div className={`ap-view-panel ${viewMode === 'cli' ? '' : 'ap-view-hidden'}`}>
          <CanvasApp
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
          />
        </div>
        {viewMode === 'map' ? (
          <div className="ap-view-panel">
            <MapView agents={mapAgents} completedWorkers={completedWorkers} />
          </div>
        ) : null}
      </main>
    </div>
  );
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}
createRoot(rootEl).render(<App />);
