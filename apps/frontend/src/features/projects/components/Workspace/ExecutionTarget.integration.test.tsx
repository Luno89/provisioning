import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ProjectSettings from '../Settings'
import { createProject } from '../../api/projects'
import { useShellStore } from '../../../platform'
import { startBackend } from '../../../../test/backend/site'
import { projectsOf, type ProjectsSide } from '../../../../test/backend/projects'
import { mountEngine } from '../../../../test/backend/engine'
import { asItOpens, openPage } from '../../../../test/backend/hooks'
import { localAgentsRouter } from '../../../../../../backend/src/machines/routes/local-agents'

let side: ProjectsSide | undefined

const backend = await startBackend(async (site) => {
  side = await projectsOf(site)
  mountEngine(site)
  site.api.use('/mesh/local-agents', localAgentsRouter({ machines: side.machines.machines }))
})
const owner = await backend.signIn()
useShellStore.getState().setUser(owner)

const kept = async (id: string) => (await backend.db.projects.getProjects()).find((project) => project.id === id)
const join = async (name: string): Promise<{ machine: string; project: string }> => {
  const machine = await side!.machines.join(name, (await side!.machines.accounts.createJoinCode(owner.id)).code)
  const own = (await backend.db.projects.getProjects()).find((project) => project.executionTarget?.kind === 'local-device' && project.executionTarget.deviceId === machine)
  if (!own) throw new Error(`joining ${name} made no project of its own`)
  return { machine, project: own.id }
}

const settings = (projectId: string) => openPage(<ProjectSettings projectId={projectId} onDeleted={() => undefined} />, { followsSocket: false })
const select = () => screen.queryByRole<HTMLSelectElement>('combobox', { name: 'Execution target' })
const option = (box: HTMLSelectElement, value: string) => Array.from(box.options).find((one) => one.value === value)
const showing = (value: string, offers?: string) => () => {
  const box = select()
  return box && !box.disabled && box.value === value && (offers === undefined || option(box, offers) !== undefined) ? box : null
}

describe('where a project\'s work runs, chosen in its Settings', () => {
  it('moves the work from the person\'s machine to the sandboxed cluster and back, the project kept where the page shows it', async () => {
    const desk = await join('desk')
    const { page, on } = settings(desk.project)
    const box = await on(showing(desk.machine), asItOpens)
    expect(screen.queryByText('Where its work runs')).not.toBeNull()
    await on(showing(''), () => userEvent.selectOptions(box, ''))
    expect((await kept(desk.project))?.executionTarget).toEqual({ kind: 'k8s' })
    await on(showing(desk.machine), () => userEvent.selectOptions(select()!, desk.machine))
    expect((await kept(desk.project))?.executionTarget).toMatchObject({ kind: 'local-device', deviceId: desk.machine })
    page.unmount()
  })

  it('offers no machine another project already runs on, naming that project', async () => {
    const attic = await join('attic')
    const shed = await join('shed')
    const { page, on } = settings(attic.project)
    const box = await on(showing(attic.machine, shed.machine), asItOpens)
    const taken = option(box, shed.machine)!
    expect(taken.disabled).toBe(true)
    expect(taken.text).toBe(`shed (offline) — in use by ${(await kept(shed.project))!.name}`)
    expect(option(box, attic.machine)!.disabled).toBe(false)
    page.unmount()
  })

  it('says the server\'s reason when another project took the machine after the page read it, and stays where it was', async () => {
    const barn = await join('barn')
    const { page, on } = settings(barn.project)
    const box = await on(showing(barn.machine), asItOpens)
    await on(showing(''), () => userEvent.selectOptions(box, ''))
    await createProject({ name: 'Took the barn', executionTargetDeviceId: barn.machine })
    const refused = await on(() => screen.queryByText('That machine (at that path) is already the execution target for another project.'), () => userEvent.selectOptions(select()!, barn.machine))
    expect(refused).not.toBeNull()
    expect((await kept(barn.project))?.executionTarget).toEqual({ kind: 'k8s' })
    page.unmount()
  })
})
