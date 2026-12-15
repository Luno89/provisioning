import type { ModelStartup } from '../platform/index.js';

export interface StartupTold {
  tell(deploymentRecordId: string, startup: ModelStartup): Promise<void>;
}
