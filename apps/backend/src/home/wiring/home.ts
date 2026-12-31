import type { Database, Mounts } from '../../platform/index.js';
import type { DesignService, TalkService } from '../../projects/index.js';
import { userRoom, type SocketLike } from '../../engine-host/temporal/stream-worker.js';
import { HOME_CHANGED } from '../lib/needs-you.js';
import { approvalsWaiting, releasesWaiting, storiesToReview } from '../lib/sources.js';
import { homeRouter } from '../routes/home.js';
import { HomeService, type HomeDeps } from '../services/HomeService.js';

export interface HomeWiringDeps {
  tenant: Mounts;
  db: { infrastructure: Pick<Database['infrastructure'], 'getPendingApprovals'>; projects: Pick<Database['projects'], 'getLeaves' | 'getBranches' | 'getTrees' | 'getProjects'>; releases: Pick<Database['releases'], 'getOdooReleases'> };
  io: SocketLike;
  attention: HomeDeps['attention'];
  talk: Pick<TalkService, 'naming'>;
  designs: Pick<DesignService, 'waiting'>;
}

export function wireHome(deps: HomeWiringDeps): { home: HomeService } {
  const { db, io } = deps;
  const home = new HomeService({
    attention: deps.attention,
    approvals: { waiting: async (ownerId) => approvalsWaiting(await db.infrastructure.getPendingApprovals(), ownerId) },
    reviews: {
      waiting: async (ownerId) => {
        const [leaves, branches, trees] = await Promise.all([db.projects.getLeaves(), db.projects.getBranches(), db.projects.getTrees()]);
        return storiesToReview({ leaves, branches, trees }, ownerId);
      },
    },
    releases: {
      waiting: async (ownerId) => {
        const [releases, projects] = await Promise.all([db.releases.getOdooReleases(ownerId), db.projects.getProjects()]);
        return releasesWaiting(releases, projects);
      },
    },
    designs: deps.designs,
    named: { waiting: (viewer) => deps.talk.naming(viewer) },
    tell: (ownerId, said) => { io.to(userRoom(ownerId)).emit(HOME_CHANGED, said); },
    now: () => new Date(),
  });
  deps.tenant.use('/api/home', homeRouter({ home }));
  return { home };
}
