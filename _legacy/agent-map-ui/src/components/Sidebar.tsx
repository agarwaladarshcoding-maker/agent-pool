import { File, Folder, FileCode, FileSymlink, Command } from 'lucide-react';

const files = [
  { name: 'src', type: 'folder' },
  { name: 'agents', type: 'folder' },
  { name: 'orchestrator', type: 'folder' },
  { name: 'workers', type: 'folder' },
  { name: 'utils', type: 'folder' },
  { name: 'main.py', type: 'file' },
  { name: 'config.yaml', type: 'file' },
  { name: 'README.md', type: 'file' },
];

export default function Sidebar() {
  return (
    <aside className="flex flex-col h-full w-64 bg-vscode-sidebar border-r border-vscode-panel z-10">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-vscode-panel">
        <div className="w-6 h-6 rounded border border-vscode-panel flex items-center justify-center text-vscode-blue">
          <File className="w-4 h-4" />
        </div>
        <span className="text-xs font-medium text-vscode-cyan">EXPLORER</span>
        <button className="ml-auto p-1 hover:bg-vscode-panel rounded">
          <div className="w-4 h-4 rounded-full bg-vscode-blue/30" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-vscode-cyan cursor-pointer hover:bg-vscode-panel rounded">
          <Folder className="w-4 h-4" />
          <span className="font-medium">MY-PROJECT</span>
        </div>
        <div className="ml-3 space-y-0.5">
          {files.map((f) => (
            <div key={f.name} className="flex items-center gap-2 px-2 py-1 text-xs text-gray-400 rounded hover:bg-vscode-panel hover:text-vscode-cyan cursor-pointer group">
              {f.type === 'folder' ? (
                <Folder className="w-4 h-4 opacity-50 group-hover:opacity-100" />
              ) : f.name.endsWith('.py') ? (
                <FileCode className="w-4 h-4 opacity-50 group-hover:opacity-100" />
              ) : f.name.endsWith('.yaml') || f.name.endsWith('.yml') ? (
                <FileSymlink className="w-4 h-4 opacity-50 group-hover:opacity-100" />
              ) : (
                <File className="w-4 h-4 opacity-50 group-hover:opacity-100" />
              )}
              <span>{f.name}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="p-2 border-t border-vscode-panel">
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-gray-400 cursor-pointer hover:bg-vscode-panel rounded">
          <File className="w-4 h-4 opacity-50" />
          <span>OUTLINE</span>
        </div>
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-gray-400 cursor-pointer hover:bg-vscode-panel rounded mt-1">
          <Command className="w-4 h-4 opacity-50" />
          <span>TIMELINE</span>
        </div>
      </div>
    </aside>
  );
}
