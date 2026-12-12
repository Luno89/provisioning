import { LAYER_BUDGET, type Tier } from '../lib/timings.js';

export function filesListed(layer: Tier, output: string): string[] {
  const prefix = `[${layer}] `;
  return output.split('\n').filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length).trim());
}

export function workspacesWithFiles<W extends { name: string }>(workspaces: readonly W[], listed: ReadonlyMap<string, readonly string[]>): W[] {
  return workspaces.filter((workspace) => (listed.get(workspace.name)?.length ?? 0) > 0);
}

export const noFilesIn = (layer: Tier): string => `no workspace has a file of the ${layer} layer, and no layer passes on no files`;

export interface TestedWorkspace { name: string; folder: string }

export function testedWorkspaces(globs: readonly string[], dirsIn: (dir: string) => string[], hasConfig: (folder: string) => boolean): TestedWorkspace[] {
  return globs.flatMap((glob) => {
    const matched = /^([^*]+)\/\*$/.exec(glob);
    if (!matched) throw new Error(`the workspace pattern ${glob} is not <folder>/*, which is all a layer knows how to read`);
    const parent = matched[1]!;
    return dirsIn(parent).sort().map((dir) => ({ name: dir, folder: `${parent}/${dir}` })).filter((workspace) => hasConfig(workspace.folder));
  });
}

export const layerRunArgs = (layer: Tier): string[] => ['run', '--project', layer];

export function budgetAsked(layer: Tier, asked: string | undefined): { seconds: number } | { refused: string } {
  if (asked === undefined) return { seconds: LAYER_BUDGET[layer] };
  const seconds = Number(asked);
  if (!Number.isFinite(seconds) || seconds <= 0) return { refused: `--budget ${asked} is no number of seconds above zero` };
  if (seconds > LAYER_BUDGET[layer]) return { refused: `--budget ${asked} is above the ${LAYER_BUDGET[layer]} s the ${layer} layer may take; a budget only comes down` };
  return { seconds };
}
