import { useState } from 'react';
import ActivityBar from './components/ActivityBar';
import Sidebar from './components/Sidebar';
import Editor from './components/Editor';

export default function App() {
  const [activeView, setActiveView] = useState<'map' | 'cli'>('map');

  return (
    <div className="flex h-screen w-screen overflow-hidden font-sans text-sm select-none">
      <ActivityBar />
      <Sidebar />
      <Editor activeView={activeView} setActiveView={setActiveView} />
    </div>
  );
}
