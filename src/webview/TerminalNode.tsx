import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Handle,
  NodeResizeControl,
  Position,
  ResizeControlVariant,
  type NodeProps,
} from '@xyflow/react';
import { Terminal, type ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { CircleStop, Eraser, Maximize2, Square, SquareTerminal, X } from 'lucide-react';
import type { AgentId } from '../protocol';
import { subscribeTerminal, vscodeApi } from './terminalBus';
import { formatClock } from './types';
import { useNow } from './useNow';

export interface TerminalNodeData extends Record<string, unknown> {
  id: string;
  title: string;
  role: 'orchestrator' | 'worker';
  startedAt?: number;
  /** A subagent running inside another CLI: there is no process here to stop. */
  native?: boolean;
  agentId?: AgentId;
}

/**
 * Keys that stop the CLI's current turn without quitting it. Ctrl+C is wrong here: it quits
 * opencode and agy, and only clears the prompt in Claude. opencode wants Esc twice
 * ("esc again to interrupt"); in Claude a second Esc opens the rewind menu, so it gets one.
 */
const INTERRUPT_KEYS: Partial<Record<AgentId, string[]>> = {
  claude: ['\x1b'],
  agy: ['\x1b'],
  opencode: ['\x1b', '\x1b'],
};
const INTERRUPT_KEY_GAP_MS = 150;
/** How long the W × H badge stays up after a resize ends. */
const SIZE_BADGE_LINGER_MS = 1500;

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
  const overlayHostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const fitAndSyncRef = useRef<((target: HTMLDivElement | null) => void) | null>(null);
  const wasFocusedRef = useRef(false);
  const cancelInputRef = useRef<HTMLTextAreaElement | null>(null);

  const [focused, setFocused] = useState(false);
  const [showSize, setShowSize] = useState(false);
  const sizeBadgeTimerRef = useRef<number | undefined>(undefined);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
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
    fitAddonRef.current = fitAddon;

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
    // Attach to term.element so paste suppression still works when moved into the focus overlay.
    const pasteTarget = term.element ?? container;
    pasteTarget.addEventListener('paste', onPaste, true);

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
    const fitAndSync = (target: HTMLDivElement | null) => {
      if (!target || target.clientWidth === 0 || target.clientHeight === 0) return;
      try {
        fitAddonRef.current?.fit();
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
    };
    fitAndSyncRef.current = fitAndSync;

    const resizeObserver = new ResizeObserver(() => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        const activeHost = (term.element?.parentElement as HTMLDivElement | null) ?? container;
        fitAndSync(activeHost);
      });
    });
    resizeObserver.observe(container);
    resizeObserverRef.current = resizeObserver;

    return () => {
      resizeObserver.disconnect();
      resizeObserverRef.current = null;
      fitAndSyncRef.current = null;
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      pasteTarget.removeEventListener('paste', onPaste, true);
      unsub();
      dataDisp.dispose();
      linkDisp.dispose();
      term.dispose();
      termRef.current = null;
      fitAddonRef.current = null;
    };
  }, [nodeData.id]);

  useEffect(() => {
    const onFocusTerminal = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string }>).detail;
      if (detail?.id === nodeData.id) {
        termRef.current?.focus();
      }
    };
    window.addEventListener('ap:focusTerminal', onFocusTerminal);
    return () => window.removeEventListener('ap:focusTerminal', onFocusTerminal);
  }, [nodeData.id]);

  useLayoutEffect(() => {
    const term = termRef.current;
    if (!term?.element) return;

    if (focused) {
      const host = overlayHostRef.current;
      if (!host) return;
      wasFocusedRef.current = true;
      if (term.element.parentElement !== host) {
        host.appendChild(term.element);
      }
      resizeObserverRef.current?.observe(host);
      fitAndSyncRef.current?.(host);
      term.focus();

      return () => {
        resizeObserverRef.current?.unobserve(host);
        if (bodyRef.current && term.element && term.element.parentElement !== bodyRef.current) {
          bodyRef.current.appendChild(term.element);
        }
      };
    }

    if (wasFocusedRef.current) {
      wasFocusedRef.current = false;
      fitAndSyncRef.current?.(bodyRef.current);
      term.focus();
    }
  }, [focused]);

  const closeCancelDialog = useCallback(() => {
    setCancelOpen(false);
    termRef.current?.focus();
  }, []);

  const confirmCancel = useCallback(() => {
    vscodeApi.postMessage({
      type: 'worker:cancel',
      id: nodeData.id,
      reason: cancelReason,
    });
    setCancelOpen(false);
    termRef.current?.focus();
  }, [cancelReason, nodeData.id]);

  useEffect(() => {
    if (!cancelOpen) return;
    cancelInputRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeCancelDialog();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        e.stopPropagation();
        confirmCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [cancelOpen, closeCancelDialog, confirmCancel]);

  const isWorker = nodeData.role === 'worker';

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    termRef.current?.clear();
    termRef.current?.focus();
  };

  const handleInterrupt = (e: React.MouseEvent) => {
    e.stopPropagation();
    // With the CLI gone the card is a plain shell: Ctrl+C is the right key there.
    const keys = running ? (INTERRUPT_KEYS[nodeData.agentId as AgentId] ?? ['\x1b']) : ['\x03'];
    keys.forEach((data, i) => {
      window.setTimeout(
        () => vscodeApi.postMessage({ type: 'pty:write', id: nodeData.id, data }),
        i * INTERRUPT_KEY_GAP_MS
      );
    });
    termRef.current?.focus();
  };

  const onResizeStart = () => {
    window.clearTimeout(sizeBadgeTimerRef.current);
    setShowSize(true);
  };
  const onResizeEnd = () => {
    window.clearTimeout(sizeBadgeTimerRef.current);
    sizeBadgeTimerRef.current = window.setTimeout(() => setShowSize(false), SIZE_BADGE_LINGER_MS);
  };
  useEffect(() => () => window.clearTimeout(sizeBadgeTimerRef.current), []);

  const openCancelDialog = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!running) return;
    setCancelReason('');
    setCancelOpen(true);
  };

  const isNative = Boolean(nodeData.native);
  const interruptLabel = running
    ? 'Stop the current turn (sends Esc; the CLI keeps running)'
    : 'Interrupt the shell command (sends Ctrl+C)';

  const renderSharedActions = () => (
    <>
      <button
        type="button"
        className="ap-node-tool-btn"
        aria-label="Clear the screen (the process keeps running)"
        title="Clear the screen (the process keeps running)"
        onClick={handleClear}
      >
        <Eraser size={13} />
      </button>
      {isNative ? null : isWorker ? (
        <button
          type="button"
          className="ap-node-tool-btn ap-node-tool-warn"
          aria-label="Cancel this worker"
          title="Cancel this worker… (asks why, then tells the orchestrator)"
          disabled={!running}
          onClick={openCancelDialog}
        >
          <CircleStop size={13} />
        </button>
      ) : (
        <button
          type="button"
          className="ap-node-tool-btn ap-node-tool-warn"
          aria-label={interruptLabel}
          title={interruptLabel}
          onClick={handleInterrupt}
        >
          <Square size={12} />
        </button>
      )}
    </>
  );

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
        onResizeStart={onResizeStart}
        onResizeEnd={onResizeEnd}
      />
      <NodeResizeControl
        position="bottom"
        variant={ResizeControlVariant.Line}
        minHeight={200}
        maxHeight={900}
        className="ap-resize-line"
        onResizeStart={onResizeStart}
        onResizeEnd={onResizeEnd}
      />
      <NodeResizeControl
        position="bottom-right"
        variant={ResizeControlVariant.Handle}
        minWidth={320}
        minHeight={200}
        maxWidth={1400}
        maxHeight={900}
        className="ap-resize-handle"
        onResizeStart={onResizeStart}
        onResizeEnd={onResizeEnd}
      />
      {showSize ? (
        <div className="ap-size-badge" aria-live="polite">
          {Math.round(width ?? NODE_WIDTH)} × {Math.round(height ?? NODE_HEIGHT)}
        </div>
      ) : null}
      <Handle type="target" position={Position.Left} className="ap-handle" isConnectable={false} />
      <div className="ap-titlebar terminal-drag-handle">
        <span className="ap-dot" />
        <SquareTerminal size={13} className="ap-title-icon" />
        <span className="ap-title">{nodeData.title}</span>
        <span className={`ap-node-timer ${running ? '' : 'ap-node-timer-stopped'}`}>{elapsed}</span>
        <span className="ap-badge">{nodeData.role}</span>
        <div className="ap-titlebar-actions nodrag" onMouseDown={(e) => e.stopPropagation()}>
          {renderSharedActions()}
          <button
            type="button"
            className="ap-node-focus-btn"
            aria-label="Focus: open this terminal full screen"
            title="Focus: open this terminal full screen"
            onClick={(e) => {
              e.stopPropagation();
              setFocused(true);
            }}
          >
            <Maximize2 size={12} />
            <span>Focus</span>
          </button>
        </div>
      </div>
      <div
        ref={bodyRef}
        className="ap-term-body nodrag nopan nowheel"
        onMouseDown={() => termRef.current?.focus()}
      />
      <Handle type="source" position={Position.Right} className="ap-handle" isConnectable={false} />
      {focused
        ? createPortal(
            <div
              className="ap-focus-backdrop"
              onMouseDown={(e) => {
                e.stopPropagation();
                if (e.target === e.currentTarget) setFocused(false);
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className={`ap-focus-panel ${isWorker ? 'ap-node-worker' : 'ap-node-orchestrator'}`}
                role="dialog"
                aria-modal="true"
                aria-label={`${nodeData.title} focused terminal`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="ap-focus-header">
                  <span className="ap-dot" />
                  <SquareTerminal size={13} className="ap-title-icon" />
                  <span className="ap-title">{nodeData.title}</span>
                  <span className={`ap-node-timer ${running ? '' : 'ap-node-timer-stopped'}`}>{elapsed}</span>
                  <span className="ap-badge">{nodeData.role}</span>
                  <div className="ap-titlebar-actions" onMouseDown={(e) => e.stopPropagation()}>
                    {renderSharedActions()}
                    <button
                      type="button"
                      className="ap-node-tool-btn"
                      aria-label="Back to canvas"
                      title="Back to canvas"
                      onClick={(e) => {
                        e.stopPropagation();
                        setFocused(false);
                      }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
                <div
                  ref={overlayHostRef}
                  className="ap-term-body ap-focus-body"
                  onMouseDown={() => termRef.current?.focus()}
                />
              </div>
            </div>,
            document.body
          )
        : null}
      {cancelOpen
        ? createPortal(
            <div
              className="ap-cancel-backdrop"
              onMouseDown={(e) => {
                e.stopPropagation();
                if (e.target === e.currentTarget) closeCancelDialog();
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="ap-cancel-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby={`ap-cancel-title-${nodeData.id}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="ap-cancel-header">
                  <h3 id={`ap-cancel-title-${nodeData.id}`} className="ap-cancel-title">
                    Cancel this worker?
                  </h3>
                  <button
                    type="button"
                    className="ap-form-cancel-x"
                    aria-label="Keep running"
                    title="Keep running"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeCancelDialog();
                    }}
                  >
                    <X size={14} />
                  </button>
                </div>
                <label htmlFor={`ap-cancel-reason-${nodeData.id}`} className="ap-cancel-desc">
                  Tell the orchestrator why (optional):
                </label>
                <textarea
                  id={`ap-cancel-reason-${nodeData.id}`}
                  ref={cancelInputRef}
                  className="ap-cancel-textarea"
                  rows={3}
                  maxLength={2000}
                  autoFocus
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Optional reason…"
                />
                <div className="ap-cancel-actions">
                  <button
                    type="button"
                    className="ap-set-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeCancelDialog();
                    }}
                  >
                    Keep running
                  </button>
                  <button
                    type="button"
                    className="ap-set-btn ap-cancel-confirm-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      confirmCancel();
                    }}
                  >
                    Cancel worker
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
});

TerminalNode.displayName = 'TerminalNode';
