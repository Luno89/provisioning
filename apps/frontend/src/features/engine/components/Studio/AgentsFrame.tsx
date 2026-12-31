import type { ReactNode } from 'react'
import { PageHeader } from '../../../../shared/components/PageHeader'
import { Tabs } from '../../../../shared/components/Tabs'
import { AGENTS_ABOUT, AGENTS_TABS, agentsTabAt, agentsTabPath, atAgentsTabTop } from '../../lib/agents-tabs'

export default function AgentsFrame({ pathname, onOpen, children }: { pathname: string; onOpen: (path: string) => void; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-6 pt-5 max-[760px]:px-4">
        <PageHeader title="Agents" {...(atAgentsTabTop(pathname) ? { about: AGENTS_ABOUT } : {})} />
        <Tabs label="Agents" tabs={AGENTS_TABS} current={agentsTabAt(pathname)} onChoose={(tab) => onOpen(agentsTabPath(tab))} />
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  )
}
