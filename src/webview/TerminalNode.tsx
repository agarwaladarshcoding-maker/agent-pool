import React, { memo, useEffect, useRef, useState } from 'react';
import {
  Handle,
  NodeResizeControl,
  Position,
  ResizeControlVariant,
  type NodeProps,
} from '@xyflow/react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Eraser, SquareTerminal, OctagonX } from 'lucide-react';
import { subscribeTerminal, vscodeApi } from './terminalBus';

export interface TerminalNodeData extends Record<string, unknown> {
  id: string;
  title: string;
  role: 'orchestrator' | 'worker';
  startedAt?: number;
}

export const NODE_WIDTH = 560;
export const NODE_HEIGHT = 340;

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const TerminalNode = memo(({ data, width, height }: NodeProps) => {
  const nodeData = data as TerminalNodeData;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [elapsed, setElapsed] = useState('00:00');

  useEffect(() => {
    const start = nodeData.startedAt ?? Date.now();
    setElapsed(formatElapsed(Date.now() - start));
    const timer = setInterval(() => {
      setElapsed(formatElapsed(Date.now() - start));
    }, 1000);
    return () => clearInterval(timer);
  }, [nodeData.startedAt]);

  useEffect(() => {
    const container = bodyRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      lineHeight: 1.25,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      theme: {
        background: '#111119',
        foreground: '#ececf1',
        cursor: '#7c66dc',
        selectionBackground: 'rgba(110, 86, 207, 0.32)',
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

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    termRef.current?.clear();
    termRef.current?.focus();
  };

  const handleInterrupt = (e: React.MouseEvent) => {
    e.stopPropagation();
    vscodeApi.postMessage({ type: 'pty:write', id: nodeData.id, data: '\x03' });
    termRef.current?.focus();
  };

  return (
    <div
      className={`ap-node ${isWorker ? 'ap-node-worker' : 'ap-node-orchestrator'}`}
      style={{ width: width ?? NODE_WIDTH, height: height ?? NODE_HEIGHT }}
    >
      <NodeResizeControl
        position="right"
        variant={ResizeControlVariant.Line}
        minWidth={320}
        maxWidth={1400}
        className="ap-resize-line"
      />
      <NodeResizeControl
        position="bottom"
        variant={ResizeControlVariant.Line}
        minHeight={200}
        maxHeight={900}
        className="ap-resize-line"
      />
      <NodeResizeControl
        position="bottom-right"
        variant={ResizeControlVariant.Handle}
        minWidth={320}
        minHeight={200}
        maxWidth={1400}
        maxHeight={900}
        className="ap-resize-handle"
      />
      <Handle type="target" position={Position.Left} className="ap-handle" isConnectable={false} />
      <div className="ap-titlebar terminal-drag-handle">
        <span className="ap-dot" />
        <SquareTerminal size={13} className="ap-title-icon" />
        <span className="ap-title">{nodeData.title}</span>
        <span className="ap-node-timer">{elapsed}</span>
        <span className="ap-badge">{nodeData.role}</span>
        <div className="ap-titlebar-actions nodrag">
          <button
            type="button"
            className="ap-node-tool-btn"
            aria-label="Clear terminal scrollback"
            title="Clear terminal view"
            onClick={handleClear}
          >
            <Eraser size={12} />
          </button>
          {!isWorker ? (
            <button
              type="button"
              className="ap-node-tool-btn ap-node-tool-warn"
              aria-label="Send Ctrl+C interrupt"
              title="Send Ctrl+C"
              onClick={handleInterrupt}
            >
              <OctagonX size={12} />
            </button>
          ) : null}
        </div>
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
