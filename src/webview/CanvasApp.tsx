import React, { useEffect } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  Panel,
  useReactFlow,
  type Node,
  type Edge,
  type OnNodesChange,
  type OnEdgesChange,
  type NodeTypes,
} from '@xyflow/react';
import { LayoutGrid, Maximize2 } from 'lucide-react';
import { TerminalNode } from './TerminalNode';

const nodeTypes: NodeTypes = {
  terminal: TerminalNode,
};

interface CanvasProps {
  nodes: Node[];
  edges: Edge[];
  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  onTidyLayout: () => void;
  chatId?: string;
}

function FocusNodeListener({ chatId }: { chatId?: string }): React.ReactElement | null {
  const { fitView, getNode } = useReactFlow();
  useEffect(() => {
    const onFocusNode = (event: Event) => {
      const detail = (event as CustomEvent).detail as { chatId?: string; id: string } | undefined;
      if (!chatId || !detail || detail.chatId !== chatId) return;
      if (!getNode(detail.id)) return;
      fitView({ nodes: [{ id: detail.id }], padding: 0.15, duration: 250, maxZoom: 1 });
      window.dispatchEvent(new CustomEvent('ap:focusTerminal', { detail: { id: detail.id } }));
    };
    window.addEventListener('ap:focusNode', onFocusNode);
    return () => window.removeEventListener('ap:focusNode', onFocusNode);
  }, [chatId, fitView, getNode]);
  return null;
}

function CanvasToolbar({ onTidyLayout }: { onTidyLayout: () => void }): React.ReactElement {
  const { fitView } = useReactFlow();

  return (
    <Panel position="top-right" className="ap-canvas-tools">
      <button
        type="button"
        className="ap-canvas-tool-btn"
        onClick={() => fitView({ padding: 0.2, duration: 180 })}
        title="Fit all terminals into view"
      >
        <Maximize2 size={12} />
        <span>Fit</span>
      </button>
      <button
        type="button"
        className="ap-canvas-tool-btn"
        onClick={() => {
          onTidyLayout();
          setTimeout(() => fitView({ padding: 0.2, duration: 180 }), 30);
        }}
        title="Auto-arrange terminal positions"
      >
        <LayoutGrid size={12} />
        <span>Tidy</span>
      </button>
    </Panel>
  );
}

export function CanvasApp({
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onTidyLayout,
  chatId,
}: CanvasProps): React.ReactElement {
  return (
    <div className="ap-canvas-wrap">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesDraggable={true}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        defaultViewport={{ x: 24, y: 24, zoom: 0.88 }}
        minZoom={0.25}
        maxZoom={2}
      >
        <Background gap={22} size={1} color="#222233" />
        <Controls showInteractive={false} />
        <CanvasToolbar onTidyLayout={onTidyLayout} />
        <FocusNodeListener chatId={chatId} />
      </ReactFlow>
    </div>
  );
}
