import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'delete', 'get', 'put'))
import { getAppHealth, getClusterHealth, removeAlertRule, setHistoryDays } from './monitoring'
import { removePushDevice } from './notifications'
import { api } from '../../../api/client'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const { get, put, delete: del } = answeringApi(api)

describe('monitoring, asked about a thing by an id whatever it carries', () => {
  it('reads the health of the app and cluster it names, and keeps the history of the cluster it names', async () => {
    await getAppHealth(AWKWARD_ID, '1h')
    await getClusterHealth(AWKWARD_ID, '1h')
    await setHistoryDays(AWKWARD_ID, 7)
    expect(get).toHaveBeenCalledWith(`/monitoring/apps/${AWKWARD_SEGMENT}`, { params: { range: '1h' } })
    expect(get).toHaveBeenCalledWith(`/monitoring/clusters/${AWKWARD_SEGMENT}`, { params: { range: '1h' } })
    expect(put).toHaveBeenCalledWith(`/monitoring/clusters/${AWKWARD_SEGMENT}/history`, { days: 7 })
  })

  it('removes the alert rule and the push device it names', async () => {
    await removeAlertRule(AWKWARD_ID)
    await removePushDevice(AWKWARD_ID)
    expect(del).toHaveBeenCalledWith(`/monitoring/rules/${AWKWARD_SEGMENT}`)
    expect(del).toHaveBeenCalledWith(`/notifications/push/${AWKWARD_SEGMENT}`)
  })
})
