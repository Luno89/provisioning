import type { HeldOnProject } from '../routes/people.js';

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
