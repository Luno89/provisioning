import { koalaAsked, type Asks } from '../koalas.js';
import type { CliIo } from '../signed-in.js';
import { ON_A_KOALA, TAKES_A_KOALA, type Answer, type Command } from './command.js';

export interface Project {
  id: string;
  name: string;
  status?: string;
  reason?: string;
  can: string[];
}

const projectsOf = (ask: Asks): Promise<Project[]> => ask<Project[]>('/projects');

export async function projectNamed(ask: Asks, named: string): Promise<Project> {
  const held = await projectsOf(ask);
  const byId = held.find(({ id }) => id === named);
  if (byId) return byId;
  const [first, ...others] = held.filter(({ name }) => name === named);
  if (!first) throw new Error(`you are on no project ${named} there; koala projects list shows the ones you are on`);
  if (others.length > 0) throw new Error(`${others.length + 1} projects there are named ${named}; say which by its id: ${[first, ...others].map(({ id }) => id).join(', ')}`);
  return first;
}

const projectLine = ({ id, name, status, reason }: Project): string =>
  `${id}  ${name}${status ? `  ${status.replaceAll('-', ' ')}${reason ? `: ${reason}` : ''}` : ''}`;

export async function projects(io: CliIo, address?: string | undefined): Promise<Answer> {
  const held = await projectsOf((await koalaAsked(io, address)).ask);
  return {
    record: held.map(({ id, name, status, reason, can }) => ({ id, name, status, reason, can })),
    lines: held.length ? held.map(projectLine) : ['You are on no projects there.'],
  };
}

export const PROJECTS: readonly Command[] = [
  { name: 'projects list', takes: TAKES_A_KOALA, about: 'the projects you are on, and how each is', words: 0, options: ON_A_KOALA, run: (io, given) => projects(io, given.text('koala')) },
];
