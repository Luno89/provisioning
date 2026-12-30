import { describe, expect, it } from 'vitest'
import type { Cluster } from '../../infrastructure'
import { EMPTY_WIZARD_DATA } from './wizard-defaults'
import { appTypeFields } from './wizard-seed'

const image = (name: string) => ({ webRepo: `${name}/web`, webTag: '1', dbRepo: `${name}/db`, dbTag: '2' })
const plain: Cluster = { id: 'c1', name: 'dev', machineId: 'dev', status: 'healthy' }
const rig: Cluster = { id: 'gpu1', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] }

describe('what choosing an app sets in its form', () => {
  it('names it after the app, with the images and the way to install it that the catalogue gives', () => {
    const fields = appTypeFields(EMPTY_WIZARD_DATA, 'wordpress', { helm: image('helm'), native: image('native'), hasDatabase: true, strategies: ['native', 'helm'] }, [plain])
    expect(EMPTY_WIZARD_DATA.strategy).toBe('native')
    expect(fields).toEqual({ appType: 'wordpress', clusterId: '', strategy: 'native', name: 'Wordpress-Production', odooRepo: 'native/web', odooTag: '1', pgRepo: 'native/db', pgTag: '2' })
  })

  it('keeps a name the person typed, and a way to install only while the app offers it', () => {
    const typed = { ...EMPTY_WIZARD_DATA, name: 'family-photos', strategy: 'helm' as const }
    const fields = appTypeFields(typed, 'immich', { helm: image('helm'), native: image('native'), hasDatabase: false, strategies: ['native'] }, [plain])
    expect(fields.name).toBe('family-photos')
    expect(fields.strategy).toBe('native')
    expect(fields.odooRepo).toBe('native/web')
  })

  it('picks the only machine with a GPU for an app that needs one, and drops a machine without', () => {
    const needsGpu = { helm: image('helm'), native: image('native'), hasDatabase: false, strategies: ['native' as const], gpuOnly: true }
    expect(appTypeFields({ ...EMPTY_WIZARD_DATA, clusterId: 'c1' }, 'vllm', needsGpu, [plain, rig]).clusterId).toBe('gpu1')
    expect(appTypeFields({ ...EMPTY_WIZARD_DATA, clusterId: 'c1' }, 'vllm', needsGpu, [plain]).clusterId).toBe('')
    expect(appTypeFields({ ...EMPTY_WIZARD_DATA, clusterId: 'c1' }, 'odoo', { ...needsGpu, gpuOnly: false }, [plain, rig]).clusterId).toBe('c1')
  })
})
