import React, { memo, useEffect, useMemo } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from '@xyflow/react';
import { useNow } from './useNow';
import { SquareTerminal } from 'lucide-react';
import { formatClock } from './types';

export interface MapAgentRecord {
  id: string;
  title: string;
  role: 'orchestrator' | 'worker';
  parentId?: string;
  startedAt: number;
  /** When the current CLI run started; defaults to startedAt. */
  runningSince?: number;
  /** Set once the CLI (or its terminal) ended; the clock freezes here. */
  endedAt?: number;
  task?: string;
  exitCode?: number;
}

interface MapCardData extends Record<string, unknown> {
  agent: MapAgentRecord;
  now: number;
  activeWorkers: number;
  completedWorkers: number;
}

const MapAgentNode = memo(({ data }: NodeProps) => {
  const { agent, now, activeWorkers, completedWorkers } = data as MapCardData;
  const isWorker = agent.role === 'worker';
  const exited = agent.endedAt !== undefined || typeof agent.exitCode === 'number';
  const runningSince = agent.runningSince ?? agent.startedAt;
  const elapsed = formatClock((agent.endedAt ?? now) - runningSince);

  return (
    <div
      className={`ap-map-card ${
        exited
          ? 'ap-map-card-exited'
          : isWorker
            ? 'ap-map-card-worker'
            : 'ap-map-card-orchestrator'
      }`}
      style={{ cursor: 'pointer' }}
      title="Open this agent's terminal in the CLI view"
    >
      <Handle type="target" position={Position.Left} className="ap-handle" isConnectable={false} />
      <div className="ap-map-card-header">
        <span className={`ap-map-dot ${exited ? 'ap-map-dot-exited' : 'ap-map-dot-live'}`} />
        <span className="ap-map-name">{agent.title}</span>
        <span className="ap-badge">{isWorker ? 'Subagent' : 'Orchestrator'}</span>
      </div>
      <div className="ap-map-card-meta">
        <span className="ap-map-status">
          {typeof agent.exitCode === 'number'
            ? `Exited (${agent.exitCode})`
            : exited
              ? 'Stopped'
              : 'Running'}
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
      {/* The whole card opens it (onNodeClick); this makes that visible. */}
      <div className="ap-map-open-cli">
        <SquareTerminal size={11} />
        <span>Open in CLI</span>
      </div>
      <Handle type="source" position={Position.Right} className="ap-handle" isConnectable={false} />
    </div>
  );
});

MapAgentNode.displayName = 'MapAgentNode';

function MapRefitOnFocus(): React.ReactElement | null {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const refit = () => requestAnimationFrame(() => fitView({ padding: 0.3 }));
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refit();
    };
    const onFocus = refit;
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };
  }, [fitView]);
  return null;
}

const mapNodeTypes: NodeTypes = {
  mapAgent: MapAgentNode,
};

interface MapViewProps {
  agents: MapAgentRecord[];
  completedWorkers: number;
  onOpenAgent?: (id: string) => void;
}

export function MapView({ agents, completedWorkers, onOpenAgent }: MapViewProps): React.ReactElement {
  const anyRunning = agents.some((a) => a.endedAt === undefined);
  const now = useNow(anyRunning);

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
        .map((w) => {
          const running = w.endedAt === undefined;
          const elapsed = formatClock((w.endedAt ?? now) - (w.runningSince ?? w.startedAt));
          return {
            id: `map-edge-${w.parentId}-${w.id}`,
            source: w.parentId!,
            target: w.id,
            animated: running,
            label: `${running ? 'running' : 'done'} · ${elapsed}`,
            labelStyle: { fill: '#a7f3d0', fontSize: 11, fontWeight: 500 },
            labelBgStyle: { fill: '#15151f', fillOpacity: 0.95 },
            labelBgPadding: [6, 3] as [number, number],
            labelBgBorderRadius: 4,
            markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' },
            style: { stroke: '#10b981', strokeWidth: 2 },
          };
        }),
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
        onNodeClick={(_, node) => onOpenAgent?.(node.id)}
      >
        <Background gap={22} size={1} color="#222233" />
        <Controls showInteractive={false} />
        <MapRefitOnFocus />
      </ReactFlow>
    </div>
  );
}
