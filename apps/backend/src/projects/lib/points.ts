import type { ProjectMetadata } from '../../platform/index.js';
import { primaryProjectId, type Tree } from './trees.js';

export const MAX_POINTS = 100;

export const isPoints = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_POINTS;

export const NOT_POINTS = `Points are a whole number from 0 to ${MAX_POINTS}, or none.`;

export const pointsSaid = (points: number): string => `${points} ${points === 1 ? 'point' : 'points'}`;

export const outlinedPoints = (points: number | undefined): string => (points === undefined ? 'no points yet' : pointsSaid(points));

export function usesPoints(tree: Pick<Tree, 'projectIds'>, projects: readonly Pick<ProjectMetadata, 'id' | 'usesPoints'>[]): boolean {
  const projectId = primaryProjectId(tree);
  return projects.some((project) => project.id === projectId && project.usesPoints === true);
}
