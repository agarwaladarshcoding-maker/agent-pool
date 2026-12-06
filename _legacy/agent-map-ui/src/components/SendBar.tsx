import { Send } from 'lucide-react';

const agents = ['Orchestrator', 'Gemini CLI', 'OpenCode', 'Antigravity'];
const quickChips = ['All agents', 'Gemini CLI', 'OpenCode', 'Antigravity'];

export default function SendBar() {
  return (
    <div className="h-[60px] border-t border-vscode-panel bg-vscode-sidebar p-3 flex items-center gap-3">
      <div className="flex items-center gap-2 text-xs text-gray-400">
        <span>Send to:</span>
        <select className="bg-vscode-dark border border-vscode-panel rounded px-2 py-1.5 text-xs text-gray-300 focus:outline-none focus:border-vscode-blue cursor-pointer">
          {agents.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      </div>
      <div className="flex-1 overflow-x-auto flex gap-2 px-2">
        {quickChips.map((chip) => (
          <button
            key={chip}
            className="px-3 py-1.5 rounded-full border border-vscode-panel bg-vscode-sidebar text-[10px] text-gray-400 hover:text-vscode-blue hover:border-vscode-blue transition-colors whitespace-nowrap"
          >
            {chip}
          </button>
        ))}
      </div>
      <div className="relative flex-1 max-w-[600px]">
        <input
          type="text"
          placeholder="Type a message to send..."
          className="w-full bg-vscode-sidebar border border-vscode-panel rounded-md px-4 py-2 text-xs text-gray-300 focus:outline-none focus:border-vscode-blue placeholder-gray-500"
        />
      </div>
      <button className="bg-vscode-blue hover:bg-vscode-blue/80 text-white px-5 py-2 rounded text-xs font-medium flex items-center gap-2 transition-colors">
        <Send className="w-3 h-3" />
        <span>Send</span>
      </button>
    </div>
  );
}
