import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
};

const vscode = acquireVsCodeApi();

const container = document.getElementById('terminal');
if (!container) {
  throw new Error('Missing #terminal container');
}

const term = new Terminal({
  cursorBlink: true,
  fontSize: 13,
  fontFamily: 'Menlo, Monaco, "Courier New", monospace',
  theme: {
    background: '#1e1e1e',
    foreground: '#d4d4d4',
  },
});

const fitAddon = new FitAddon();
term.loadAddon(fitAddon);
term.open(container);
fitAddon.fit();

const TERM_ID = 'main';

term.onData((data) => {
  vscode.postMessage({ type: 'pty:write', id: TERM_ID, data });
});

const resizeObserver = new ResizeObserver(() => {
  fitAddon.fit();
  vscode.postMessage({
    type: 'pty:resize',
    id: TERM_ID,
    cols: term.cols,
    rows: term.rows,
  });
});
resizeObserver.observe(container);

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'pty:data' && msg.id === TERM_ID) {
    term.write(msg.data);
  } else if (msg.type === 'pty:exit' && msg.id === TERM_ID) {
    term.write(`\r\n\x1b[90m[Process exited with code ${msg.exitCode}]\x1b[0m\r\n`);
  } else if (msg.type === 'pty:error') {
    term.write(`\r\n\x1b[31m[PTY error: ${msg.message}]\x1b[0m\r\n`);
  }
});

vscode.postMessage({
  type: 'webview:ready',
  cols: term.cols,
  rows: term.rows,
});
