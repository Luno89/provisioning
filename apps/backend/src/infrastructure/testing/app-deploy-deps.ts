import type { Client } from '@temporalio/client';
import type { AppDeployDeps } from '../services/AppDeploy.js';
import { AppJobs } from '../services/AppJobs.js';

export type StartingDeps = Omit<AppDeployDeps, 'jobs'> & { client: () => Pick<Client, 'workflow'>; logDir: string };

export function appDeployDepsFor({ client, logDir, ...deps }: StartingDeps): AppDeployDeps {
  return { ...deps, jobs: new AppJobs({ db: deps.db, client, handOver: deps.handOver, clusterById: deps.clusterById, logDir, told: () => undefined }) };
}
