import type { MapAgentRecord } from './MapView';
import type { AgentStatus } from './NewChatForm';

export type ViewMode = 'cli' | 'map';

export interface ChatRecord {
  id: string;
  title: string;
  orchestratorId: AgentStatus['id'];
  allowedWorkers: AgentStatus['id'][];
  activeView: ViewMode;
  mapAgents: MapAgentRecord[];
  completedWorkers: number;
}
