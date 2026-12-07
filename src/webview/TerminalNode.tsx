import React, { memo, useEffect, useRef, useState } from 'react';
import {
  Handle,
  NodeResizeControl,
  Position,
  ResizeControlVariant,
  type NodeProps,
} from '@xyflow/react';
import { Terminal, type ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Eraser, SquareTerminal, OctagonX } from 'lucide-react';
import { subscribeTerminal, vscodeApi } from './terminalBus';
import { formatClock } from './types';
import { useNow } from './useNow';

export interface TerminalNodeData extends Record<string, unknown> {
  id: string;
  title: string;
  role: 'orchestrator' | 'worker';
  startedAt?: number;
}

export const NODE_WIDTH = 560;
export const NODE_HEIGHT = 340;

const URL_PATTERN = /https?:\/\/[^\s"'<>`]+/gi;
const TRAILING_URL_PUNCTUATION = /[.,;:!?)\]}]$/;
/** VS Code may fire its own native paste event shortly after Cmd+V, so keep ignoring it for a while. */
const PASTE_SUPPRESS_MS = 400;

function readCssVar(names: string[]): string {
  const styles = getComputedStyle(document.documentElement);
  for (const name of names) {
    const value = styles.getPropertyValue(name).trim();
    if (value) return value;
  }
  return '';
}

export const TerminalNode = memo(({ data, width, height }: NodeProps) => {
  const nodeData = data as TerminalNodeData;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [clock, setClock] = useState(() => ({
    runningSince: nodeData.startedAt ?? Date.now(),
    endedAt: undefined as number | undefined,
  }));
  const running = clock.endedAt === undefined;
  const now = useNow(running);
  const elapsed = formatClock((clock.endedAt ?? now) - clock.runningSince);

  useEffect(() => {
    const container = bodyRef.current;
    if (!container) return;

    const fontFamily =
      readCssVar(['--vscode-terminal-font-family', '--vscode-editor-font-family']) ||
      'Menlo, Monaco, "Courier New", monospace';
    const fontSize =
      Number.parseFloat(
        readCssVar(['--vscode-terminal-font-size', '--vscode-editor-font-size'])
      ) || 12;

    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      lineHeight: 1.25,
      fontFamily,
      scrollback: 10000,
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

    const linkDisp = term.registerLinkProvider({
      provideLinks: (lineNumber, callback) => {
        const line = term.buffer.active.getLine(lineNumber - 1);
        if (!line) {
          callback(undefined);
          return;
        }
        const text = line.translateToString(true);
        const links: ILink[] = [];
        URL_PATTERN.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = URL_PATTERN.exec(text))) {
          let url = match[0];
          while (TRAILING_URL_PUNCTUATION.test(url)) url = url.slice(0, -1);
          if (url.length <= 'https://'.length) continue;
          const start = match.index;
          links.push({
            range: {
              start: { x: start + 1, y: lineNumber },
              end: { x: start + url.length, y: lineNumber },
            },
            text: url,
            activate: (_event, linkText) => {
              vscodeApi.postMessage({ type: 'ui:openUrl', url: linkText });
            },
          });
        }
        callback(links.length ? links : undefined);
      },
    });

    const isMac = /mac/i.test(navigator.platform || navigator.userAgent);
    let suppressNativePaste = false;
    let suppressedUntil = 0;

    const copySelection = () => {
      const selection = term.getSelection();
      if (!selection || !navigator.clipboard) return;
      void navigator.clipboard.writeText(selection).catch(() => {});
    };

    const pasteFromClipboard = () => {
      if (!navigator.clipboard) return;
      suppressNativePaste = true;
      navigator.clipboard
        .readText()
        .then((text) => {
          if (text) term.paste(text);
          suppressNativePaste = false;
          // VS Code's own paste event can arrive after the read resolves: keep ignoring it briefly.
          suppressedUntil = Date.now() + PASTE_SUPPRESS_MS;
        })
        .catch(() => {
          // Clipboard permission denied: let the user use the terminal's own paste.
          suppressNativePaste = false;
        });
    };

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const key = event.key.toLowerCase();
      const copyCombo =
        (isMac && event.metaKey && !event.shiftKey && key === 'c') ||
        (event.ctrlKey && event.shiftKey && key === 'c');
      const pasteCombo =
        (isMac && event.metaKey && !event.shiftKey && key === 'v') ||
        (event.ctrlKey && event.shiftKey && key === 'v');

      if (copyCombo) {
        copySelection();
        return false;
      }

      // Ctrl+C copies only when there is a selection; otherwise xterm sends \x03.
      if (!isMac && event.ctrlKey && !event.shiftKey && key === 'c' && term.hasSelection()) {
        copySelection();
        return false;
      }

      if (pasteCombo) {
        event.preventDefault();
        pasteFromClipboard();
        return false;
      }

      return true;
    });

    // Stop the browser's native paste from reaching xterm while we paste via the Clipboard API.
    const onPaste = (event: ClipboardEvent) => {
      if (!suppressNativePaste && Date.now() > suppressedUntil) return;
      event.preventDefault();
      event.stopPropagation();
    };
    container.addEventListener('paste', onPaste, true);

    const unsub = subscribeTerminal(nodeData.id, {
      onData: (chunk) => term.write(chunk),
      onExit: (exitCode) => {
        setClock((prev) => (prev.endedAt === undefined ? { ...prev, endedAt: Date.now() } : prev));
        term.write(`\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m\r\n`);
      },
      onState: (state) => {
        setClock((prev) =>
          state.running
            ? { runningSince: state.at, endedAt: undefined }
            : { ...prev, endedAt: state.at }
        );
      },
    });

    let resizeFrame = 0;
    let lastCols = term.cols;
    let lastRows = term.rows;
    const resizeObserver = new ResizeObserver(() => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        if (container.clientWidth === 0 || container.clientHeight === 0) return;
        try {
          fitAddon.fit();
          if (term.cols !== lastCols || term.rows !== lastRows) {
            lastCols = term.cols;
            lastRows = term.rows;
            vscodeApi.postMessage({
              type: 'pty:resize',
              id: nodeData.id,
              cols: term.cols,
              rows: term.rows,
            });
          }
        } catch {
          // ignore fit during teardown
        }
      });
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      container.removeEventListener('paste', onPaste, true);
      unsub();
      dataDisp.dispose();
      linkDisp.dispose();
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
        <span className={`ap-node-timer ${running ? '' : 'ap-node-timer-stopped'}`}>{elapsed}</span>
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
