import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put', 'post', 'delete'))
import { getImport, startFresh, uploadImport } from './client-import'
import { getDrift, proposeAdoption } from './customizations'
import { getProjectApp, openProjectApp } from './project-app'
import { getProjectRelease, setProjectRelease } from './release-settings'
import { decideRelease, getSignIn, listReleases, releaseAgain, releaseFiles, retestRelease, rollBackRelease } from './releases'
import { api } from '../../../api/client'
import { itAddresses } from '../../../test/addressed'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const verbs = answeringApi(api)
const { get, put } = verbs
const PROJECT = `/projects/${AWKWARD_SEGMENT}`
const RELEASE = `${PROJECT}/releases/${AWKWARD_SEGMENT}`
const APP = { url: 'https://a.example', mode: 'public' }

describe('how a project is released, asked about by an id whatever it carries', () => {
  it('reads and sets the release of the project it names', async () => {
    await getProjectRelease(AWKWARD_ID)
    await setProjectRelease(AWKWARD_ID, null)
    expect(get).toHaveBeenCalledWith(`/release-settings/projects/${AWKWARD_SEGMENT}`)
    expect(put).toHaveBeenCalledWith(`/release-settings/projects/${AWKWARD_SEGMENT}`, { release: null })
  })
})

describe('a project\'s releases, its app and its import, reached by ids whatever they carry', () => {
  itAddresses(verbs, [
    { does: 'reads the sign-ins of the project it names', call: () => getSignIn(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/sign-in`], answer: { signIns: [{ password: 'p' }] }, gives: [{ password: 'p' }] },
    { does: 'reads the releases of the project it names, with where its app answers', call: () => listReleases(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/releases`], answer: { releases: [], addresses: { live: APP.url } }, gives: { releases: [], addresses: { live: APP.url } } },
    { does: 'cuts over to the release it names', call: () => decideRelease(AWKWARD_ID, AWKWARD_ID, 'cut-over'), verb: 'post', sent: [`${RELEASE}/cut-over`, {}], gives: undefined },
    { does: 'discards the release it names once the person confirmed losing it', call: () => decideRelease(AWKWARD_ID, AWKWARD_ID, 'discard', true), verb: 'post', sent: [`${RELEASE}/discard`, { confirm: true }] },
    { does: 'rolls back the release it names', call: () => rollBackRelease(AWKWARD_ID, AWKWARD_ID), verb: 'post', sent: [`${RELEASE}/roll-back`, {}], gives: undefined },
    { does: 'tests the release it names again', call: () => retestRelease(AWKWARD_ID, AWKWARD_ID), verb: 'post', sent: [`${RELEASE}/retest`, {}], gives: undefined },
    { does: 'reads the files of the release it names', call: () => releaseFiles(AWKWARD_ID, AWKWARD_ID), verb: 'get', sent: [`${RELEASE}/files`], answer: { files: [] }, gives: { files: [] } },
    { does: 'releases again what the release it names held', call: () => releaseAgain(AWKWARD_ID, AWKWARD_ID), verb: 'post', sent: [`${RELEASE}/again`, {}], gives: undefined },
    { does: 'reads the app of the project it names', call: () => getProjectApp(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/app`], answer: { app: APP }, gives: APP },
    { does: 'says a project with no app has none', call: () => getProjectApp(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/app`], answer: { app: null }, gives: null },
    { does: 'opens the app of the project it names as the person chose', call: () => openProjectApp(AWKWARD_ID, 'public'), verb: 'post', sent: [`${PROJECT}/app/open`, { mode: 'public' }], answer: { app: APP }, gives: APP },
    { does: 'reads how far the project it names drifted from its release', call: () => getDrift(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/customizations`], answer: { changes: [] }, gives: { changes: [] } },
    { does: 'proposes adopting what drifted in the project it names', call: () => proposeAdoption(AWKWARD_ID, ['r1'], 'keep it'), verb: 'post', sent: [`${PROJECT}/customizations/adopt`, { refs: ['r1'], why: 'keep it' }], answer: { id: 'pr' }, gives: { id: 'pr' } },
    { does: 'reads the import of the project it names', call: () => getImport(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/import`], answer: { state: 'none' }, gives: { state: 'none' } },
    { does: 'starts the project it names fresh', call: () => startFresh(AWKWARD_ID), verb: 'delete', sent: [`${PROJECT}/import`], answer: { released: true }, gives: { released: true } },
  ])

  it('uploads an import into the project it names, telling the page how far it got', async () => {
    const file = new File(['zip'], 'site.zip')
    const progress: number[] = []
    put.mockResolvedValue({ data: { id: 'i1' } })
    await expect(uploadImport(AWKWARD_ID, file, 'copy', (fraction) => progress.push(fraction))).resolves.toEqual({ id: 'i1' })
    expect(put).toHaveBeenCalledWith(`${PROJECT}/import`, file, expect.objectContaining({
      params: { mode: 'copy' }, headers: { 'Content-Type': 'application/zip' }, timeout: 0, maxBodyLength: Infinity,
    }))
    const [, , config] = put.mock.calls[0] as [string, File, { onUploadProgress: (event: { loaded: number; total?: number }) => void }]
    config.onUploadProgress({ loaded: 1, total: 4 })
    config.onUploadProgress({ loaded: 1 })
    expect(progress).toEqual([0.25, 0])
  })
})
