import React, { memo, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from '@xyflow/react';

export interface MapAgentRecord {
  id: string;
  title: string;
  role: 'orchestrator' | 'worker';
  parentId?: string;
  startedAt: number;
  task?: string;
  exitCode?: number;
}

interface MapCardData extends Record<string, unknown> {
  agent: MapAgentRecord;
  now: number;
  activeWorkers: number;
  completedWorkers: number;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

const MapAgentNode = memo(({ data }: NodeProps) => {
  const { agent, now, activeWorkers, completedWorkers } = data as MapCardData;
  const isWorker = agent.role === 'worker';
  const exited = typeof agent.exitCode === 'number';
  const elapsed = formatDuration(now - agent.startedAt);

  return (
    <div
      className={`ap-map-card ${
        exited
          ? 'ap-map-card-exited'
          : isWorker
            ? 'ap-map-card-worker'
            : 'ap-map-card-orchestrator'
      }`}
    >
      <Handle type="target" position={Position.Left} className="ap-handle" isConnectable={false} />
      <div className="ap-map-card-header">
        <span className={`ap-map-dot ${exited ? 'ap-map-dot-exited' : 'ap-map-dot-live'}`} />
        <span className="ap-map-name">{agent.title}</span>
        <span className="ap-badge">{isWorker ? 'Subagent' : 'Orchestrator'}</span>
      </div>
      <div className="ap-map-card-meta">
        <span className="ap-map-status">
          {exited ? `Exited (${agent.exitCode})` : 'Running'}
        </span>
        <span className="ap-map-timer">{elapsed}</span>
      </div>
      {isWorker ? (
        agent.task ? (
          <div className="ap-map-task" title={agent.task}>
            {agent.task}
          </div>
        ) : null
      ) : (
        <div className="ap-map-counts">
          Active subagents: <strong>{activeWorkers}</strong> · Completed:{' '}
          <strong>{completedWorkers}</strong>
        </div>
      )}
      <Handle type="source" position={Position.Right} className="ap-handle" isConnectable={false} />
    </div>
  );
});

MapAgentNode.displayName = 'MapAgentNode';

const mapNodeTypes: NodeTypes = {
  mapAgent: MapAgentNode,
};

interface MapViewProps {
  agents: MapAgentRecord[];
  completedWorkers: number;
}

export function MapView({ agents, completedWorkers }: MapViewProps): React.ReactElement {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const workers = useMemo(() => agents.filter((a) => a.role === 'worker'), [agents]);

  const nodes: Node[] = useMemo(() => {
    const orch = agents.find((a) => a.role === 'orchestrator');
    const result: Node[] = [];

    if (orch) {
      const centerY = workers.length > 1 ? ((workers.length - 1) * 160) / 2 + 40 : 80;
      result.push({
        id: orch.id,
        type: 'mapAgent',
        position: { x: 60, y: centerY },
        draggable: false,
        selectable: false,
        data: {
          agent: orch,
          now,
          activeWorkers: workers.length,
          completedWorkers,
        } satisfies MapCardData,
      });
    }

    workers.forEach((w, index) => {
      result.push({
        id: w.id,
        type: 'mapAgent',
        position: { x: 460, y: 40 + index * 160 },
        draggable: false,
        selectable: false,
        data: {
          agent: w,
          now,
          activeWorkers: workers.length,
          completedWorkers,
        } satisfies MapCardData,
      });
    });

    return result;
  }, [agents, workers, now, completedWorkers]);

  const edges: Edge[] = useMemo(
    () =>
      workers
        .filter((w) => Boolean(w.parentId))
        .map((w) => ({
          id: `map-edge-${w.parentId}-${w.id}`,
          source: w.parentId!,
          target: w.id,
          animated: true,
          label: `running · ${formatDuration(now - w.startedAt)}`,
          labelStyle: { fill: '#a7f3d0', fontSize: 11, fontWeight: 500 },
          labelBgStyle: { fill: '#15151f', fillOpacity: 0.95 },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 4,
          markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' },
          style: { stroke: '#10b981', strokeWidth: 2 },
        })),
    [workers, now]
  );

  return (
    <div className="ap-canvas-wrap ap-map-wrap">
      <div className="ap-readonly-pill">
        <span className="ap-readonly-dot" />
        <span>Read-only Map</span>
      </div>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={mapNodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        fitView
        fitViewOptions={{ padding: 0.3 }}
        minZoom={0.4}
        maxZoom={1.5}
      >
        <Background gap={22} size={1} color="#222233" />
      </ReactFlow>
    </div>
  );
}
