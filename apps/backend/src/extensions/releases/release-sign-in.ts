import { isOff, type Off } from '../../platform/index.js';
import type { AppSignIn } from '../../instances/index.js';
import type { ReleaseSignIn } from './operations/handlers.js';

export function releaseSignInOf(appSignIn: Pick<AppSignIn, 'forProject' | 'recordForProject'> | Off): ReleaseSignIn {
  if (isOff(appSignIn)) {
    const refuse = async (): Promise<never> => { throw new Error(`this worker cannot sign anyone in to a project: ${appSignIn.off}`); };
    return { ready: refuse, record: refuse };
  }
  return {
    ready: (release) => appSignIn.forProject(release.ownerId, release.projectId),
    record: (release, state) => appSignIn.recordForProject(release.ownerId, release.projectId, state),
  };
}
