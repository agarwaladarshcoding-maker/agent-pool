import EditorHeader from './EditorHeader';
import ChatsPanel from './ChatsPanel';
import MainContent from './MainContent';
import SendBar from './SendBar';

interface EditorProps {
  activeView: 'map' | 'cli';
  setActiveView: (v: 'map' | 'cli') => void;
}

export default function Editor({ activeView, setActiveView }: EditorProps) {
  return (
    <div className="flex flex-col h-full w-full bg-vscode-dark overflow-hidden">
      <div className="h-8 border-b border-vscode-panel flex items-center px-3 gap-4">
        <div className="relative flex-1">
          <div className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 text-xs">
            <div className="w-3 h-3 rounded-full bg-vscode-green/30 border border-vscode-green/50" />
          </div>
          <input
            type="text"
            placeholder="my-project"
            className="w-full bg-vscode-sidebar border border-vscode-panel rounded px-3 py-1.5 text-xs text-gray-300 placeholder-gray-500 focus:outline-none focus:border-vscode-blue"
          />
        </div>
        <div className="flex items-center gap-2 text-gray-400 text-xs">
          <div className="w-1 h-4 bg-gray-600" />
          <div className="w-1 h-4 bg-gray-600" />
          <div className="w-1 h-4 bg-gray-600" />
          <div className="w-1 h-4 bg-gray-600" />
          <div className="w-1 h-4 bg-gray-600" />
        </div>
      </div>

      <div className="h-[34px] border-b border-vscode-panel flex items-center gap-1 pl-3 pr-2 overflow-x-auto">
        <button className="flex items-center gap-2 bg-vscode-tab border-b-2 border-vscode-blue px-3 py-1 text-xs text-vscode-blue border-r border-vscode-panel">
          <div className="w-4 h-4 flex items-center justify-center">
            <svg className="w-2.5 h-2.5 text-vscode-blue" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <span className="truncate max-w-[200px]">Agent Pool</span>
          <button className="ml-1 p-1 hover:bg-vscode-panel rounded text-gray-400 hover:text-vscode-blue">×</button>
        </button>
      </div>

      <div className="flex-1 overflow-hidden flex flex-col">
        <EditorHeader />
        <div className="flex-1 overflow-hidden flex">
          <ChatsPanel />
          <MainContent activeView={activeView} setActiveView={setActiveView} />
        </div>
      </div>

      <SendBar />
    </div>
  );
}
