import { describe, expect, it } from 'vitest'
import { AGENTS_TABS, agentsTabAt, agentsTabPath, atAgentsTabTop } from './agents-tabs'

describe('the tabs of Agents', () => {
  it('are Agents, Tools, Procedures, Project types and Extensions, in that order', () => {
    expect(AGENTS_TABS.map((tab) => tab.label)).toEqual(['Agents', 'Tools', 'Procedures', 'Project types', 'Extensions'])
  })

  it('gives each tab an address of its own beneath /agents, Agents at /agents itself', () => {
    expect(AGENTS_TABS.map((tab) => agentsTabPath(tab.id))).toEqual(['/agents', '/agents/tools', '/agents/procedures', '/agents/project-types', '/agents/extensions'])
  })

  it('knows the tab of every address beneath /agents, MCP servers and workspace dependencies being Tools', () => {
    for (const [pathname, tab] of [
      ['/agents', 'agents'], ['/agents/agent/koala', 'agents'], ['/agents/agent/koala/prompt', 'agents'],
      ['/agents/tools', 'tools'], ['/agents/tools/read_file/definition', 'tools'], ['/agents/mcp-servers', 'tools'], ['/agents/mcp-servers/s1/tools', 'tools'], ['/agents/dependencies/jq', 'tools'],
      ['/agents/procedures/tool-rounds/steps', 'procedures'], ['/agents/project-types', 'project-types'], ['/agents/project-types/research-paper/scaffold', 'project-types'],
      ['/agents/extensions', 'extensions'],
    ] as const) expect(agentsTabAt(pathname), pathname).toBe(tab)
  })

  it('says a person is at the top of a tab only where nothing is opened', () => {
    for (const pathname of ['/agents', '/agents/tools', '/agents/procedures', '/agents/project-types', '/agents/extensions']) expect(atAgentsTabTop(pathname), pathname).toBe(true)
    for (const pathname of ['/agents/agent/koala', '/agents/tools/read_file', '/agents/mcp-servers', '/agents/procedures/tool-rounds/steps']) expect(atAgentsTabTop(pathname), pathname).toBe(false)
  })
})
