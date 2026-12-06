import { Users, Settings, MoreVertical } from 'lucide-react';

export default function EditorHeader() {
  return (
    <div className="h-12 border-b border-vscode-panel flex items-center justify-between px-4 bg-vscode-sidebar">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1.5 text-vscode-blue">
          <Users className="w-5 h-5" />
          <span className="font-semibold text-lg tracking-tight">Agent Pool</span>
        </div>
        <div className="h-4 w-px bg-vscode-panel mx-2" />
        <div className="flex items-center gap-2 text-xs text-gray-400">
          <div className="w-2 h-2 rounded-full bg-vscode-green" />
          <span className="font-medium">Chat 1: MCP security research</span>
          <div className="w-1 h-1 bg-gray-600 rounded-full mx-1" />
          <span>4 Agents</span>
          <div className="w-1 h-1 bg-gray-600 rounded-full mx-1" />
          <span className="text-vscode-red">1 Issue</span>
        </div>
      </div>
      <div className="flex items-center gap-1 text-xs text-gray-400">
        <Settings className="w-4 h-4 cursor-pointer hover:text-vscode-blue" />
        <MoreVertical className="w-4 h-4 cursor-pointer hover:text-vscode-blue ml-2" />
      </div>
    </div>
  );
}
