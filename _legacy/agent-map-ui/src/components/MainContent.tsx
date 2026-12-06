import MapView from './MapView';
import CLIView from './CLIView';

interface MainContentProps {
  activeView: 'map' | 'cli';
  setActiveView: (v: 'map' | 'cli') => void;
}

export default function MainContent({ activeView, setActiveView }: MainContentProps) {
  return (
    <div className="flex-1 flex flex-col overflow-hidden min-w-0">
      <div className="h-[32px] border-b border-vscode-panel bg-vscode-sidebar flex items-center gap-1 px-3 overflow-x-auto">
        <button
          onClick={() => setActiveView('map')}
          className={`px-4 py-1.5 text-xs border-b-2 transition-colors ${
            activeView === 'map'
              ? 'border-vscode-blue text-vscode-blue bg-vscode-tab'
              : 'text-gray-400 hover:text-vscode-blue hover:bg-vscode-panel'
          }`}
        >
          <span className="flex items-center gap-1">
            <svg className="w-3 h-3 text-vscode-blue" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19.428 15.428a2 2 0 00-1.022-.547l-2.384-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
            </svg>
            Map View
          </span>
        </button>
        <button
          onClick={() => setActiveView('cli')}
          className={`px-4 py-1.5 text-xs border-b-2 transition-colors ${
            activeView === 'cli'
              ? 'border-vscode-blue text-vscode-blue bg-vscode-tab'
              : 'text-gray-400 hover:text-vscode-blue hover:bg-vscode-panel'
          }`}
        >
          <span className="flex items-center gap-1">
            <svg className="w-3 h-3 text-vscode-blue" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
            </svg>
            CLI View
          </span>
        </button>
      </div>
      <div className="flex-1 overflow-hidden relative">
        {activeView === 'map' ? <MapView /> : <CLIView />}
      </div>
    </div>
  );
}
