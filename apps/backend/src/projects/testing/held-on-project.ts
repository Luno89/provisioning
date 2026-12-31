import type { HeldOnProject, ProjectPeopleRouterDeps } from '../routes/people.js';

export const NOBODY_HERE: ProjectPeopleRouterDeps['presence'] = { here: () => new Set() };

export interface HeardOnProject {
  held: HeldOnProject;
  narrowed: { projectId: string; people: string[] }[];
  changed: string[][];
}

export function heldOnProject(): HeardOnProject {
  const narrowed: HeardOnProject['narrowed'] = [];
  const changed: HeardOnProject['changed'] = [];
  return {
    narrowed,
    changed,
    held: {
      narrowed: async (projectId, people) => { narrowed.push({ projectId, people }); },
      changed: (people) => { changed.push(people); },
    },
  };
}
