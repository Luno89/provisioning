import type { Site } from './site'
import { underApi } from './running'
import { TalkService } from '../../../../backend/src/projects/services/TalkService'
import { wireHome } from '../../../../backend/src/home/wiring/home'
import type { HomeDeps } from '../../../../backend/src/home/services/HomeService'

export function homeOf(site: Site, attention: HomeDeps['attention']): void {
  wireHome({ tenant: underApi(site.api), db: site.db, io: site.io, attention, talk: new TalkService({ db: site.db }) })
}
