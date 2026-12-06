import React, { useCallback, useEffect } from 'react';
import {
  MarkerType,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
} from '@xyflow/react';
import { CanvasApp } from './CanvasApp';

interface ChatCliPaneProps {
  chatId: string;
  visible: boolean;
}

export function ChatCliPane({ chatId, visible }: ChatCliPaneProps): React.ReactElement {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.chatId !== chatId) return;

      if (msg.type === 'node:add' && msg.node) {
        const { id, title, role, x, y, parentId, startedAt } = msg.node;
        setNodes((prev) => {
          let spawnX = x;
          let spawnY = y;
          if (parentId) {
            const parent = prev.find((n) => n.id === parentId);
            if (parent) {
              const parentWidth =
                typeof parent.width === 'number'
                  ? parent.width
                  : typeof parent.measured?.width === 'number'
                    ? parent.measured.width
                    : 560;
              const existingWorkers = prev.filter(
                (n) => (n.data as { role?: string } | undefined)?.role === 'worker'
              ).length;
              spawnX = parent.position.x + parentWidth + 60;
              spawnY = parent.position.y + existingWorkers * 370;
            }
          }
          return [
            ...prev,
            {
              id,
              type: 'terminal',
              position: { x: spawnX, y: spawnY },
              width: 560,
              height: 340,
              draggable: true,
              dragHandle: '.terminal-drag-handle',
              data: { id, title, role, startedAt },
            },
          ];
        });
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
        setNodes((prev) => prev.filter((n) => n.id !== msg.id));
        setEdges((prev) => prev.filter((e) => e.source !== msg.id && e.target !== msg.id));
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [chatId, setNodes, setEdges]);

  const handleTidyLayout = useCallback(() => {
    setNodes((prev) => {
      let workerIdx = 0;
      return prev.map((n) => {
        const role = (n.data as { role?: string } | undefined)?.role;
        if (role === 'orchestrator') {
          return { ...n, position: { x: 40, y: 40 }, width: 560, height: 340 };
        }
        const slot = workerIdx++;
        return {
          ...n,
          position: { x: 660, y: 40 + slot * 370 },
          width: 560,
          height: 340,
        };
      });
    });
  }, [setNodes]);

  return (
    <div className={`ap-view-panel ${visible ? '' : 'ap-view-hidden'}`}>
      <CanvasApp
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onTidyLayout={handleTidyLayout}
      />
    </div>
  );
}
