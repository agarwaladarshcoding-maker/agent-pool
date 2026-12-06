import React, { memo, useEffect, useRef } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { subscribeTerminal, vscodeApi } from './terminalBus';

export interface TerminalNodeData extends Record<string, unknown> {
  id: string;
  title: string;
  role: 'orchestrator' | 'worker';
}

export const NODE_WIDTH = 560;
export const NODE_HEIGHT = 340;

export const TerminalNode = memo(({ data, width, height }: NodeProps) => {
  const nodeData = data as TerminalNodeData;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const container = bodyRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      theme: {
        background: '#18181b',
        foreground: '#e4e4e7',
        cursor: '#f4f4f5',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    fitAddon.fit();
    termRef.current = term;

    vscodeApi.postMessage({
      type: 'pty:nodeReady',
      id: nodeData.id,
      cols: term.cols,
      rows: term.rows,
    });

    const dataDisp = term.onData((chunk) => {
      vscodeApi.postMessage({ type: 'pty:write', id: nodeData.id, data: chunk });
    });

    const unsub = subscribeTerminal(nodeData.id, {
      onData: (chunk) => term.write(chunk),
      onExit: (exitCode) => {
        term.write(`\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m\r\n`);
      },
    });

    const resizeObserver = new ResizeObserver(() => {
      if (container.clientWidth === 0 || container.clientHeight === 0) return;
      try {
        fitAddon.fit();
        vscodeApi.postMessage({
          type: 'pty:resize',
          id: nodeData.id,
          cols: term.cols,
          rows: term.rows,
        });
      } catch {
        // ignore fit during teardown
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      unsub();
      dataDisp.dispose();
      term.dispose();
      termRef.current = null;
    };
  }, [nodeData.id]);

  const isWorker = nodeData.role === 'worker';

  return (
    <div
      className={`ap-node ${isWorker ? 'ap-node-worker' : 'ap-node-orchestrator'}`}
      style={{ width: width ?? NODE_WIDTH, height: height ?? NODE_HEIGHT }}
    >
      <NodeResizer
        isVisible
        minWidth={320}
        minHeight={200}
        maxWidth={1400}
        maxHeight={900}
        handleClassName="ap-resize-handle"
        lineClassName="ap-resize-line"
      />
      <Handle type="target" position={Position.Left} className="ap-handle" isConnectable={false} />
      <div className="ap-titlebar terminal-drag-handle">
        <span className="ap-dot" />
        <span className="ap-title">{nodeData.title}</span>
        <span className="ap-badge">{nodeData.role}</span>
      </div>
      <div
        ref={bodyRef}
        className="ap-term-body nodrag nopan nowheel"
        onMouseDown={() => termRef.current?.focus()}
      />
      <Handle type="source" position={Position.Right} className="ap-handle" isConnectable={false} />
    </div>
  );
});

TerminalNode.displayName = 'TerminalNode';
