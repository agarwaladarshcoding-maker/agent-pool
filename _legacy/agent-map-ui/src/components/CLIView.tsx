import { Play } from 'lucide-react';

const cliAgents = [
  {
    id: 'gemini',
    name: 'Gemini CLI',
    status: 'Running',
    statusColor: 'text-vscode-green',
    dotColor: 'bg-vscode-green',
    live: true,
    output: [
      '$ gemini -p "search MCP security docs"',
      '> Searching the web and docs...',
      '> Found 12 relevant sources.',
      '> Downloading and indexing...',
      '> Parsing... (3/12)',
    ],
    inputPlaceholder: 'Type to this agent...',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    status: 'API key error',
    statusColor: 'text-vscode-red',
    dotColor: 'bg-vscode-red',
    output: [
      '$ opencode run "analyze repo"',
      '[ERROR] API key not found.',
      'Hint: Set OPENCODE_API_KEY in your',
      'environment or in settings.',
    ],
    inputPlaceholder: 'Type to this agent...',
  },
  {
    id: 'orchestrator',
    name: 'Orchestrator: Claude Code',
    status: 'Running',
    statusColor: 'text-vscode-green',
    dotColor: 'bg-vscode-green',
    output: [
      '$ claude-code --pool',
      '[INFO] Starting agent pool...',
      '[INFO] Agents: Gemini CLI,',
      'OpenCode, Antigravity',
      '[INFO] Dispatching task...',
      '[INFO] Monitoring agents...',
    ],
    inputPlaceholder: 'Type to this agent...',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    status: 'Waiting for permission',
    statusColor: 'text-vscode-yellow',
    dotColor: 'bg-vscode-yellow',
    output: [
      '$ antigravity run --task "read sensitive files"',
      '[PERMISSION] This agent is requesting access to:',
      '- Read files in: /src, /config',
      'This may include sensitive information.',
      'Approve this request to continue? (yes/no)',
    ],
    inputPlaceholder: 'Type to this agent...',
  },
  {
    id: 'spawning',
    name: 'Spawning...',
    status: '',
    output: [
      'Initializing agent instance...',
      'Pulling runtime image...',
      'Setting up environment...',
    ],
    inputPlaceholder: '',
  },
];

export default function CLIView() {
  return (
    <div className="flex-1 bg-vscode-dark overflow-hidden relative p-2">
      {/* Left side - Orchestrator node */}
      <div className="absolute left-2 top-2 w-[300px] h-[600px] flex flex-col gap-2">
        <div className="flex-1 rounded-xl border border-vscode-purple bg-vscode-purple/10 p-3 shadow-xl">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-xs font-mono text-vscode-cyan">&gt;_</span>
            <span className="text-sm font-semibold text-vscode-cyan">Orchestrator: Claude Code</span>
            <div className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded-full border border-vscode-green bg-vscode-green/10 text-[10px] font-medium text-vscode-green">
              <div className="w-2 h-2 rounded-full bg-vscode-green" />
              <span>Running</span>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto font-mono text-xs text-vscode-cyan mb-3">
            $ claude-code --pool<br />
            [INFO] Starting agent pool...<br />
            [INFO] Agents: Gemini CLI,<br />
            OpenCode, Antigravity<br />
            [INFO] Dispatching task...<br />
            [INFO] Monitoring agents...
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder="Type to this agent..."
              className="flex-1 bg-vscode-sidebar border border-vscode-panel rounded px-2 py-1.5 text-xs text-gray-300 focus:outline-none focus:border-vscode-blue"
            />
            <button className="bg-vscode-blue hover:bg-vscode-blue/80 text-white px-3 py-1.5 rounded text-xs font-medium flex items-center gap-1">
              <Play className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Right side - Terminal panels */}
      <div className="absolute right-2 top-2 bottom-2 w-[520px] flex flex-col gap-2 overflow-y-auto">
        {cliAgents.map((agent) => (
          <div
            key={agent.id}
            className={`rounded-xl border p-3 shadow-xl min-h-[120px] flex flex-col ${
              agent.id === 'gemini' ? 'border-vscode-green bg-vscode-green/10' :
              agent.id === 'opencode' ? 'border-vscode-red bg-vscode-red/10' :
              agent.id === 'antigravity' ? 'border-vscode-yellow bg-vscode-yellow/10' :
              agent.id === 'spawning' ? 'border-dashed border-gray-600 bg-gray-900/30' :
              'border-vscode-purple bg-vscode-purple/10'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-vscode-cyan">&gt;_</span>
                <span className="text-sm font-semibold text-vscode-cyan">{agent.name}</span>
                {agent.status && (
                  <span className={`ml-1 px-2 py-0.5 rounded-full border text-[10px] font-medium ${
                    agent.statusColor === 'text-vscode-green'
                      ? 'border-vscode-green bg-vscode-green/10 text-vscode-green'
                      : agent.statusColor === 'text-vscode-red'
                      ? 'border-vscode-red bg-vscode-red/10 text-vscode-red'
                      : 'border-vscode-yellow bg-vscode-yellow/10 text-vscode-yellow'
                  }`}>
                    {agent.status}
                  </span>
                )}
                {agent.live && (
                  <span className="ml-1 px-2 py-0.5 rounded-full border border-vscode-green bg-vscode-green/20 text-[10px] font-medium text-vscode-green">
                    <div className="w-2 h-2 rounded-full bg-vscode-green animate-pulse" /> Live
                  </span>
                )}
              </div>
              <button className="p-1 hover:bg-vscode-panel rounded text-gray-400 hover:text-vscode-blue">
                <div className="w-3 h-3 rounded border border-current" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto font-mono text-xs text-vscode-cyan mb-2 space-y-1">
              {agent.output.map((line, i) => (
                <div key={i} className="text-gray-400">{line}</div>
              ))}
            </div>
            {agent.inputPlaceholder && (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder={agent.inputPlaceholder}
                  className="flex-1 bg-vscode-sidebar border border-vscode-panel rounded px-2 py-1.5 text-xs text-gray-300 focus:outline-none focus:border-vscode-blue"
                />
                <button className="bg-vscode-blue hover:bg-vscode-blue/80 text-white px-3 py-1.5 rounded text-xs font-medium flex items-center gap-1">
                  <Play className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        ))}
        <div className="mt-2 rounded-xl border border-dashed border-gray-600 bg-gray-900/30 p-3">
          <div className="flex items-center gap-2 mb-2">
            <div className="w-2 h-2 rounded-full bg-gray-600 animate-pulse" />
            <span className="text-xs font-semibold text-gray-400">Spawning...</span>
          </div>
          <div className="font-mono text-xs text-gray-400 space-y-1">
            <div>Initializing agent instance...</div>
            <div>Pulling runtime image...</div>
            <div>Setting up environment...</div>
          </div>
        </div>
      </div>
    </div>
  );
}
