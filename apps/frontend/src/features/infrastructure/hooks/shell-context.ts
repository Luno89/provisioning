import React from 'react';
import type { Cluster } from '../types/cluster';
import type { Deployment } from '../types/deployment';
import type { ProviderStatus } from '../types/credentials';

export interface ShellContext {
  clusters: Cluster[];
  deployments: Deployment[];
  providers: ProviderStatus[];
  setShowAppModal: (show: boolean) => void;
  openDashboard: (type: 'cluster' | 'app', id: string) => void;
}

export const ShellContextInstance = React.createContext<ShellContext | null>(null);
export const useShellContext = () => React.useContext(ShellContextInstance);
