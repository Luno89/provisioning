import type { Router } from 'express'
import type { Site } from './site'
import { outsideThisTier } from './outside'
import { TalkService } from '../../../../backend/src/projects/services/TalkService'
import { DesignService } from '../../../../backend/src/projects/services/DesignService'
import { wireHome } from '../../../../backend/src/home/wiring/home'
import type { HomeDeps } from '../../../../backend/src/home/services/HomeService'

const API = '/api'

export const underApi = (api: Router) => ({
  use: (path: string, router: Router) => {
    if (!path.startsWith(`${API}/`)) throw new Error(`${path} is not under ${API}, where the integration tier's backend serves`)
    return api.use(path.slice(API.length), router)
  },
})

export function homeOf(site: Site, attention: HomeDeps['attention']): void {
  const { api, db, io } = site
  const designs = new DesignService({ db, book: outsideThisTier('design pages'), notices: outsideThisTier('design notices'), changed: () => undefined })
  wireHome({ tenant: underApi(api), db, io, attention, talk: new TalkService({ db }), designs })
}
