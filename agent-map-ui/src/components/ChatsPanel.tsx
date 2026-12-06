import { Plus, MoreVertical } from 'lucide-react';

const chats = [
  { id: '1', title: 'Chat 1: MCP security research', active: true, dot: 'bg-vscode-green' },
  { id: '2', title: 'Chat 2: Refactor auth module', active: false, dot: 'bg-vscode-green' },
  { id: '3', title: 'Chat 3: New chat', active: false, dot: 'bg-gray-600' },
];

export default function ChatsPanel() {
  return (
    <div className="w-72 border-r border-vscode-panel bg-vscode-sidebar flex flex-col overflow-hidden">
      <div className="p-4 border-b border-vscode-panel">
        <button className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-vscode-sidebar border border-vscode-blue rounded text-vscode-blue text-sm font-medium hover:bg-vscode-panel transition-colors">
          <Plus className="w-4 h-4" />
          <span>New Chat</span>
        </button>
      </div>
      <div className="px-4 py-2 border-b border-vscode-panel text-[10px] uppercase text-gray-500 font-medium tracking-wider">
        Chats
      </div>
      <div className="flex-1 overflow-y-auto p-1 space-y-1">
        {chats.map((chat) => (
          <button
            key={chat.id}
            className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-sm transition-all ${
              chat.active
                ? 'bg-vscode-panel text-vscode-cyan border-l-2 border-vscode-cyan'
                : 'text-gray-400 hover:bg-vscode-panel/50 hover:text-vscode-cyan'
            }`}
          >
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <div className={`w-2 h-2 rounded-full ${chat.dot}`} />
              <span className="truncate">{chat.title}</span>
            </div>
            <MoreVertical className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
          </button>
        ))}
      </div>
    </div>
  );
}
