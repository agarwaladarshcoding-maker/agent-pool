import React, { useCallback, useEffect, useRef } from 'react';
import {
  MarkerType,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
} from '@xyflow/react';
import { CanvasApp } from './CanvasApp';
import type { AgentId, CardSize, MapNode } from '../protocol';

interface ChatCliPaneProps {
  chatId: string;
  visible: boolean;
  /** Size each CLI's new cards open at, from Settings. */
  cardSizes?: Partial<Record<AgentId, CardSize>>;
}

const FALLBACK_SIZE: CardSize = { width: 560, height: 340 };
const GAP = 30;

const nodeSize = (n: Node): CardSize => ({
  width: typeof n.width === 'number' ? n.width : (n.measured?.width ?? FALLBACK_SIZE.width),
  height: typeof n.height === 'number' ? n.height : (n.measured?.height ?? FALLBACK_SIZE.height),
});

export function ChatCliPane({
  chatId,
  visible,
  cardSizes,
}: ChatCliPaneProps): React.ReactElement {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const sizesRef = useRef(cardSizes);
  sizesRef.current = cardSizes;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.chatId !== chatId) return;

      if (msg.type === 'node:add' && msg.node) {
        const { id, title, role, x, y, parentId, startedAt, native, agentId } = msg.node as MapNode;
        const size = (agentId && sizesRef.current?.[agentId]) || FALLBACK_SIZE;
        setNodes((prev) => {
          let spawnX = x;
          let spawnY = y;
          if (parentId) {
            const parent = prev.find((n) => n.id === parentId);
            if (parent) {
              spawnX = parent.position.x + nodeSize(parent).width + 60;
              // Stack under the lowest card already in that column, whatever its size.
              const column = prev.filter(
                (n) => n.id !== parentId && Math.abs(n.position.x - spawnX) < 40
              );
              spawnY = column.length
                ? Math.max(...column.map((n) => n.position.y + nodeSize(n).height)) + GAP
                : parent.position.y;
            }
          }
          return [
            ...prev,
            {
              id,
              type: 'terminal',
              position: { x: spawnX, y: spawnY },
              width: size.width,
              height: size.height,
              draggable: true,
              dragHandle: '.terminal-drag-handle',
              data: { id, title, role, startedAt, native: Boolean(native), agentId },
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
    // Line cards up again; each card keeps the size it has now.
    setNodes((prev) => {
      let y = 40;
      let workerX = 660;
      const orch = prev.find((n) => (n.data as { role?: string } | undefined)?.role === 'orchestrator');
      if (orch) workerX = 40 + nodeSize(orch).width + 60;
      return prev.map((n) => {
        if (n === orch) return { ...n, position: { x: 40, y: 40 } };
        const position = { x: workerX, y };
        y += nodeSize(n).height + GAP;
        return { ...n, position };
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
