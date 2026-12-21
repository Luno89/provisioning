import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import ExtensionsView from './Studio/ExtensionsView'
import { RunSignals } from './EngineRun/PoisoningSignals'
import { startBackend } from '../../../test/backend/site'
import { mountEngine } from '../../../test/backend/engine'
import { asItOpens, openPage } from '../../../test/backend/hooks'

const backend = await startBackend((site) => { mountEngine(site) })
const owner = await backend.signIn()
await backend.db.engine.savePoisoningSignal({
  id: 'finding-host', ownerId: owner.id, kind: 'unvouched-host', severity: 'medium', state: 'open', at: new Date().toISOString(), readsKey: 'reads-1', runId: 'run-poisoned', tool: 'fetch_web_page', said: 'fetched a host only a log named', host: 'evil.example',
})

const opened = (part: ReactNode) => openPage(part, { followsSocket: false })

describe('the engine\'s pages, once the person\'s session has ended elsewhere', () => {
  it('says why a finding in a run could not be dismissed, and leaves it open', async () => {
    const { page, on } = opened(<RunSignals runId="run-poisoned" />)
    const finding = await on(() => screen.queryByTestId('poisoning-signal'), asItOpens)
    await backend.signOut()
    const dismiss = () => userEvent.click(within(finding).getByRole('button', { name: 'Dismiss' }))
    expect((await on(() => within(finding).queryByRole('alert'), dismiss)).textContent).toBe('Unauthorized: Session missing')
    expect(within(finding).getByRole('button', { name: 'Dismiss' })).toBeTruthy()
    page.unmount()
  })

  it('says why the extensions cannot be listed', async () => {
    const { page, on } = opened(<ExtensionsView />)
    expect((await on(() => screen.queryByRole('alert'), asItOpens)).textContent).toBe('Koala could not read its extensions: Unauthorized: Session missingTry again')
    expect(screen.queryByRole('button', { name: /New extension/ })).toBeNull()
    page.unmount()
    await backend.signIn()
  })
})
