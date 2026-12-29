import type { Site } from './site'
import { underApi } from './running'
import { wireHome } from '../../../../backend/src/home/wiring/home'
import type { HomeDeps } from '../../../../backend/src/home/services/HomeService'

export function homeOf(site: Site, attention: HomeDeps['attention']): void {
  wireHome({ tenant: underApi(site.api), db: site.db, io: site.io, attention })
}
