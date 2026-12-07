import React, { useCallback, useEffect, useRef } from 'react';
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
  workerWidth: number;
  workerHeight: number;
}

export function ChatCliPane({
  chatId,
  visible,
  workerWidth = 560,
  workerHeight = 340,
}: ChatCliPaneProps): React.ReactElement {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const sizeRef = useRef({ width: workerWidth, height: workerHeight });
  sizeRef.current = { width: workerWidth, height: workerHeight };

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
              const { height: workerH } = sizeRef.current;
              const existingWorkers = prev.filter(
                (n) => (n.data as { role?: string } | undefined)?.role === 'worker'
              ).length;
              spawnX = parent.position.x + parentWidth + 60;
              spawnY = parent.position.y + existingWorkers * (workerH + 30);
            }
          }
          const { width: workerW, height: workerH } = sizeRef.current;
          return [
            ...prev,
            {
              id,
              type: 'terminal',
              position: { x: spawnX, y: spawnY },
              width: role === 'worker' ? workerW : 560,
              height: role === 'worker' ? workerH : 340,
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
    const { width: workerW, height: workerH } = sizeRef.current;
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
          position: { x: 660, y: 40 + slot * (workerH + 30) },
          width: workerW,
          height: workerH,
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
        chatId={chatId}
      />
    </div>
  );
}
