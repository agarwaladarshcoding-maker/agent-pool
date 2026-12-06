import { Terminal, Check, X } from 'lucide-react';

const agents = [
  {
    id: 'orchestrator',
    name: 'Orchestrator: Claude Code',
    status: 'Running',
    statusColor: 'text-vscode-green',
    dotColor: 'bg-vscode-green',
    time: '12m 34s',
    actions: [<Terminal key="t" className="w-3 h-3 mr-1" />, 'Open Terminal'],
    subtext: 'Running',
    color: 'border-vscode-purple',
    bg: 'bg-vscode-purple/10',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    status: 'Running',
    statusColor: 'text-vscode-green',
    dotColor: 'bg-vscode-green',
    time: '8m 21s',
    actions: [<Terminal key="t" className="w-3 h-3 mr-1" />, 'Open Terminal'],
    subtext: 'Searching docs...',
    color: 'border-vscode-green',
    bg: 'bg-vscode-green/10',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    status: 'API key error',
    statusColor: 'text-vscode-red',
    dotColor: 'bg-vscode-red',
    time: '6m 05s',
    actions: [<Terminal key="t" className="w-3 h-3 mr-1" />, 'Open Terminal'],
    subtext: '',
    color: 'border-vscode-red',
    bg: 'bg-vscode-red/10',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    status: 'Waiting for permission',
    statusColor: 'text-vscode-yellow',
    dotColor: 'bg-vscode-yellow',
    time: '3m 47s',
    actions: [
      <span key="a" className="flex items-center gap-1 px-2 py-0.5 rounded border border-vscode-green bg-vscode-green/20 text-vscode-green text-[10px]">
        <Check className="w-2.5 h-2.5" /> Approve
      </span>,
      <span key="d" className="flex items-center gap-1 px-2 py-0.5 rounded border border-vscode-red bg-vscode-red/20 text-vscode-red text-[10px]">
        <X className="w-2.5 h-2.5" /> Deny
      </span>,
      <Terminal key="t" className="w-3 h-3 mr-1 mt-1" />,
      'Open Terminal',
    ],
    subtext: '',
    color: 'border-vscode-yellow',
    bg: 'bg-vscode-yellow/10',
  },
  {
    id: 'spawning',
    name: 'Spawning...',
    status: '',
    statusColor: '',
    dotColor: '',
    time: '',
    actions: [],
    subtext: 'Spawning...',
    color: 'border-gray-600',
    bg: 'bg-gray-900/30',
    dashed: true,
  },
];

const connections = [
  { from: 'orchestrator', to: 'gemini', labelOut: 'spawned', labelBack: 'result', curve: 'top' },
  { from: 'orchestrator', to: 'opencode', labelOut: 'spawned', labelBack: 'result', curve: 'mid' },
  { from: 'orchestrator', to: 'antigravity', labelOut: 'spawned', labelBack: 'result', curve: 'bottom' },
  { from: 'orchestrator', to: 'spawning', labelOut: 'spawned', labelBack: 'result', curve: 'bottom-mid' },
];

export default function MapView() {
  return (
    <div className="flex-1 bg-vscode-dark overflow-hidden relative">
      <div className="absolute top-4 right-4 flex items-center gap-2 px-3 py-1.5 rounded bg-vscode-sidebar border border-vscode-panel">
        <div className="w-2 h-2 rounded-full bg-vscode-green" />
        <span className="text-xs text-gray-400">Read-only</span>
      </div>
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <svg className="w-full h-full" viewBox="0 0 1400 700">
          {/* Connections */}
          {connections.map((conn, i) => (
            <g key={i}>
              <path
                d={getCurve(conn)}
                stroke="#7c3aed"
                strokeWidth="2"
                fill="none"
                strokeDasharray="4 2"
              />
              <marker id="arrow" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto" markerUnits="strokeWidth">
                <path d="M0,0 L0,6 L9,3 z" fill="#7c3aed" />
              </marker>
            </g>
          ))}
          {/* Nodes - rendered absolutely below */}
        </svg>
        <div className="absolute inset-0 pointer-events-none">
          {agents.map((agent) => (
            <AgentNode key={agent.id} agent={agent} />
          ))}
        </div>
      </div>
    </div>
  );
}

function getCurve(conn: any) {
  const positions: Record<string, { x: number; y: number }> = {
    orchestrator: { x: 180, y: 340 },
    gemini: { x: 620, y: 140 },
    opencode: { x: 620, y: 300 },
    antigravity: { x: 620, y: 460 },
    spawning: { x: 620, y: 620 },
  };
  const from = positions[conn.from];
  const to = positions[conn.to];
  const cp1x = from.x + 180;
  const cp1y = from.y;
  const cp2x = to.x - 180;
  const cp2y = to.y;
  return `M ${from.x + 120} ${from.y} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${to.x} ${to.y}`;
}

function AgentNode({ agent }: { agent: any }) {
  const positions: Record<string, { x: number; y: number; w: number; h: number }> = {
    orchestrator: { x: 30, y: 220, w: 200, h: 240 },
    gemini: { x: 460, y: 40, w: 260, h: 180 },
    opencode: { x: 460, y: 200, w: 260, h: 160 },
    antigravity: { x: 460, y: 380, w: 260, h: 200 },
    spawning: { x: 460, y: 600, w: 260, h: 160 },
  };
  const pos = positions[agent.id];
  return (
    <div
      className={`absolute rounded-xl border p-3 shadow-xl min-w-[200px] transition-all ${
        agent.color
      } ${agent.bg} ${agent.dashed ? 'border-dashed border-gray-600 bg-transparent' : ''}`}
      style={{ left: pos.x, top: pos.y, width: pos.w, height: pos.h }}
    >
      <div className="flex items-center gap-2 mb-3">
        <span className="text-xs font-mono text-vscode-cyan">&gt;_</span>
        <span className="text-sm font-semibold text-vscode-cyan">{agent.name}</span>
        {agent.status && (
          <div className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded-full border border-vscode-green bg-vscode-green/10 text-[10px] font-medium">
            <div className={`w-2 h-2 rounded-full ${agent.dotColor}`} />
            <span className={agent.statusColor}>{agent.status}</span>
          </div>
        )}
      </div>
      {agent.subtext && (
        <div className="mb-3">
          <div className="flex items-center gap-1 mb-1">
            <div className={`w-2 h-2 rounded-full ${agent.dotColor}`} />
            <span className="text-xs text-gray-400">{agent.subtext}</span>
          </div>
        </div>
      )}
      {agent.time && (
        <div className="flex items-center gap-2 mb-3 text-[10px] text-gray-500">
          <div className="w-3 h-3 rounded-full border border-gray-600 flex items-center justify-center">
            <div className="w-1 h-1 rounded-full bg-gray-400" />
          </div>
          <span>{agent.time}</span>
        </div>
      )}
      {agent.actions.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-3">
          {agent.actions.map((a: any, i: number) => (
            <span key={i} className={typeof a === 'string' ? 'px-2 py-1 rounded bg-vscode-sidebar border border-vscode-panel text-[10px] text-gray-400' : 'px-2 py-1 rounded text-[10px]'}>
              {a}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
