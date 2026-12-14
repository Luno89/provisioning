export const STANDING_WORKFLOWS = {
  dependencyWatch: 'dependency-watch',
  storedFilesSweep: 'stored-files-sweep',
} as const;

export type StandingWorkflowId = typeof STANDING_WORKFLOWS[keyof typeof STANDING_WORKFLOWS];
