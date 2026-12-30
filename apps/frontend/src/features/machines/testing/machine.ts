export const machine = (overrides: Record<string, unknown> = {}) => ({
  id: 'dev-1', name: 'My Laptop', rootDir: '/x', createdAt: '2026-01-01T00:00:00Z', online: true, agents: [], manualAgents: [], agentSignIns: {}, hiddenFolders: [], ...overrides,
})
