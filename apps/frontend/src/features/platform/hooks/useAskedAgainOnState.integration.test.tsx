import { afterAll, describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '../../../api/client'
import { DEPENDENCY_CHANGED } from '@koala/engine-core/socket-again'
import { useAskedAgainOnState } from './useAskedAgainOnState'
import { getSocket } from '../stores/socket'
import { startBackend } from '../../../test/backend/site'
import { pageSocketsOf, type PageSockets } from '../../../test/backend/sockets'
import { asItOpens, openPage } from '../../../test/backend/hooks'
import { roleFromEnv } from '../../../../../backend/src/platform/lib/platform-role'
import { generateAppSigningKey, generateIdentityKey } from '../../../../../backend/src/instances/lib/identity-token'
import { asyncRoute } from '../../../../../backend/src/platform/middleware/async-route'
import { DependencyStates } from '../../../../../backend/src/platform/services/DependencyStates'
import { socketsHearDependencies } from '../../../../../backend/src/platform/wiring/dependency-sockets'

const refusedConnection = (): Error => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })

const states = new DependencyStates({ process: 'backend', described: ['gitea'], log: () => undefined })
afterAll(() => { states.stop() })

let giteaAnswers = false
const asked = { files: 0, refused: 0 }
let sockets: PageSockets | undefined

const backend = await startBackend((site) => {
  sockets = pageSocketsOf(site, roleFromEnv({ ROLE: 'root', ROOT_IDENTITY_KEY: generateIdentityKey(), ROOT_APP_SIGNING_KEY: generateAppSigningKey() }))
  socketsHearDependencies(site.io, states)
  site.api.get('/asked-again/files', asyncRoute(async (_req, res) => {
    asked.files += 1
    if (!giteaAnswers) throw states.failed('gitea', refusedConnection())
    res.json('the files')
  }))
  site.api.get('/asked-again/refused', asyncRoute(async (_req, res) => {
    asked.refused += 1
    res.status(403).json({ error: 'Only the owner can change this project.' })
  }))
})
await backend.signIn()
await sockets!.open()

const filesAsked = () => api.get<string>('/asked-again/files').then((answer) => answer.data)
const refusedAsked = () => api.get<string>('/asked-again/refused').then((answer) => answer.data)

function Files() {
  useAskedAgainOnState()
  const files = useQuery({ queryKey: ['asked-again', 'files'], queryFn: filesAsked })
  const refused = useQuery({ queryKey: ['asked-again', 'refused'], queryFn: refusedAsked })
  return (
    <div>
      {files.isError ? <p role="alert">{errorMessage(files.error)}</p> : <p>{files.data}</p>}
      {refused.isError && <p role="alert">{errorMessage(refused.error)}</p>}
    </div>
  )
}

describe('a page whose request met a dependency that is down', () => {
  it('shows the dependency\'s state at once, asks again the moment the backend says it answers, and never asks a refusal again', async () => {
    const { on } = openPage(<Files />, { followsSocket: true })
    await on(() => screen.queryByText(/^Gitea isn't answering since .*: it refused the connection \(ECONNREFUSED\)$/), asItOpens)
    await on(() => screen.queryByText('Only the owner can change this project.'), asItOpens)
    expect(asked).toEqual({ files: 1, refused: 1 })

    await on(() => screen.queryByText('the files'), () => new Promise<void>((heard) => {
      getSocket().once(DEPENDENCY_CHANGED, () => { heard() })
      giteaAnswers = true
      states.answered('gitea')
    }))
    expect(asked).toEqual({ files: 2, refused: 1 })
    expect(screen.getByText('Only the owner can change this project.')).toBeTruthy()
  })
})
