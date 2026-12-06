import React, { useEffect } from 'react';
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
              markerEnd: { type: MarkerType.ArrowClosed, color: '#4ec9b0' },
              style: { stroke: '#4ec9b0', strokeWidth: 2 },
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

  return (
    <div className={`ap-view-panel ${visible ? '' : 'ap-view-hidden'}`}>
      <CanvasApp
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
      />
    </div>
  );
}
