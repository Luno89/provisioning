import React from 'react';
import type { Cluster } from '../types/cluster';
import type { Deployment } from '../../apps';
import type { ProviderStatus } from '../types/credentials';

export interface ShellContext {
  clusters: Cluster[];
  deployments: Deployment[];
  appsRead: boolean;
  providers: ProviderStatus[];
  setShowAppModal: (show: boolean) => void;
  openClusterLogs: (clusterId: string) => void;
}

export const ShellContextInstance = React.createContext<ShellContext | null>(null);
export const useShellContext = () => React.useContext(ShellContextInstance);
