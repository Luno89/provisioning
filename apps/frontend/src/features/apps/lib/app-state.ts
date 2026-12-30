import type { StateTone } from '../../../shared/components/State'
import { NO_WEB_UI_APP_TYPES } from './app-ui'

export interface AppState { word: string; tone: StateTone }

const STATES: Record<string, AppState> = {
  running: { word: 'Running', tone: 'good' },
  deploying: { word: 'Deploying', tone: 'warn' },
  destroying: { word: 'Removing', tone: 'warn' },
  unhealthy: { word: 'Not running', tone: 'bad' },
  failed: { word: 'Failed', tone: 'bad' },
}

export const appState = (status: string): AppState => STATES[status] ?? { word: status, tone: 'off' }

export function opensAt(app: { status: string; appType?: string; url?: string }): string | undefined {
  if (app.status !== 'running' || !app.url || NO_WEB_UI_APP_TYPES.has(app.appType || '')) return undefined
  return app.url
}

export interface AppAddresses { public?: string; local?: string }

export function addressesOf(app: { isExposedPublicly?: boolean; publicExposureUrl?: string; isExposedLocally?: boolean; localExposureUrl?: string; exposurePath?: string }): AppAddresses {
  const path = app.exposurePath || ''
  return {
    ...(app.isExposedPublicly && app.publicExposureUrl ? { public: app.publicExposureUrl + path } : {}),
    ...(app.isExposedLocally && app.localExposureUrl ? { local: app.localExposureUrl + path } : {}),
  }
}
