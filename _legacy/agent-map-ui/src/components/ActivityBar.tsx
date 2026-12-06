import { LayoutDashboard, Search, FileText, Zap, Settings, GitBranch, Monitor } from 'lucide-react';

const navItems = [
  { icon: LayoutDashboard, label: 'Explorer' },
  { icon: Search, label: 'Search' },
  { icon: FileText, label: 'Source Control' },
  { icon: Zap, label: 'Run and Debug' },
  { icon: Settings, label: 'Extensions' },
];

const bottomItems = [
  { icon: GitBranch, label: 'Accounts' },
  { icon: Monitor, label: 'More' },
];

export default function ActivityBar() {
  return (
    <aside className="flex flex-col h-full w-12 bg-vscode-sidebar border-r border-vscode-panel p-1 text-vscode-cyan transition-colors hover:bg-vscode-panel">
      <div className="flex flex-col items-center justify-start gap-4 pt-4">
        {navItems.map((item) => (
          <button key={item.label} className="w-8 h-8 flex items-center justify-center rounded hover:bg-vscode-tab text-vscode-cyan/60 hover:text-vscode-cyan transition-colors">
            <item.icon className="w-5 h-5" />
          </button>
        ))}
      </div>
      <div className="mt-auto flex flex-col items-center gap-4 pb-4">
        {bottomItems.map((item) => (
          <button key={item.label} className="w-8 h-8 flex items-center justify-center rounded hover:bg-vscode-tab text-vscode-cyan/60 hover:text-vscode-cyan transition-colors">
            <item.icon className="w-5 h-5" />
          </button>
        ))}
      </div>
    </aside>
  );
}
