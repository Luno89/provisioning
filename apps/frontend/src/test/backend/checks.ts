import type { Site } from './site'
import type { ProjectsSide } from './projects'
import { outsideThisTier } from './outside'
import { standInMemoryIndex } from './memory-index'
import { evalsLevel2Router } from '../../../../backend/src/checks/routes/evals-level2'
import { Level2Service, temporalCheckRunner } from '../../../../backend/src/checks/services/Level2Service'
import { BenchService, type BenchDeps } from '../../../../backend/src/checks/services/BenchService'
import { PracticeService } from '../../../../backend/src/memory/services/PracticeService'
import { AgentChangeService } from '../../../../backend/src/engine/services/AgentChangeService'
import { createStoredToolCatalogue } from '../../../../backend/src/engine-host/registries/tool-catalogue-store'
import { grantsActingAsOwner } from '../../../../backend/src/engine/testing/run-grants'
import { DependencyStates } from '../../../../backend/src/platform/services/DependencyStates'

export interface ChecksSide {
  level2: Level2Service
  bench: BenchService
}

export interface ChecksGiven {
  idleTimer: BenchDeps['idleTimer']
  modelMissing: BenchDeps['modelMissing']
}

export function checksOf(site: Site, side: ProjectsSide, given: ChecksGiven): ChecksSide {
  const { db } = site
  const catalogue = createStoredToolCatalogue({ tools: { list: (ownerId) => db.engine.getEngineTools(ownerId) } })
  const level2 = new Level2Service({
    checks: temporalCheckRunner(() => side.temporal.client, 'engine-ops-queue'),
    tools: (ownerId) => catalogue.list(ownerId),
    agents: async (ownerId) => (await side.registry.agents(ownerId)).map((agent) => agent.slug),
    procedures: async (ownerId) => (await side.registry.procedures(ownerId)).map((procedure) => procedure.id),
    store: db.checks,
    dependencies: new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'] }),
    ...grantsActingAsOwner(db.engine),
  })
  const indexing = standInMemoryIndex()
  const practices = new PracticeService({ store: db.memory, indexing })
  const notes = new PracticeService({ store: db.memory, indexing, category: 'tool_note' })
  const changes = new AgentChangeService({
    store: db.checks,
    savePrompt: () => { throw new Error('saving an agent\'s prompt is the Studio\'s, not mounted with the checks') },
    handOff: () => { throw new Error('handing a procedure change to the agent builder starts a run, not mounted with the checks') },
  })
  const bench = new BenchService({
    store: db,
    scenarios: async (ownerId) => (await level2.scenarios(ownerId)).map((scenario) => ({ id: scenario.id, agent: scenario.agent, onBench: scenario.onBench })),
    fingerprints: async () => ({}),
    practices,
    notes,
    changes,
    earlier: (run) => level2.earlier(run),
    notifyChange: () => undefined,
    start: () => { throw new Error('the bench starting on its own is not what the integration tier proves') },
    serving: async () => undefined,
    benchRunning: async (ownerId) => (await level2.list(ownerId)).some((run) => run.state === 'running'),
    agentsRunning: outsideThisTier<{ run: () => Promise<boolean> }>('Temporal\'s workflow list').run,
    idleTimer: given.idleTimer,
    notify: () => undefined,
    modelMissing: given.modelMissing,
  })
  site.api.use('/evals/level2', evalsLevel2Router({ level2, bench, practices, notes, changes }))
  return { level2, bench }
}
