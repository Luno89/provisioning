import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OUT } from './artifacts.js';
import { repoGraphsSetup } from './graph-setup.js';
import { LAYER_GRAPHS, type HeldGraphs, type LayerGraph } from './repo-graph.js';

interface Holding { held: () => HeldGraphs; project: { name: string; provide: (key: string, value: unknown) => void } }

function layer(name: string): Holding {
  let held: HeldGraphs = {};
  return { held: () => held, project: { name, provide: (_key, value) => { held = value as HeldGraphs; } } };
}

const files = (held: HeldGraphs): string[] => (Object.keys(LAYER_GRAPHS) as LayerGraph[]).map((name) => held[name] ?? '');

const SAME_DISK_AS_THE_GRAPHS = OUT;
const disks: string[] = [];

afterEach(() => {
  for (const disk of disks.splice(0)) rmSync(disk, { recursive: true, force: true });
});

function ownDisk(): string {
  mkdirSync(SAME_DISK_AS_THE_GRAPHS, { recursive: true });
  const disk = mkdtempSync(join(SAME_DISK_AS_THE_GRAPHS, 'held-'));
  disks.push(disk);
  return disk;
}

describe('the repo graphs a layer holds', () => {
  it('are each layer\'s own when two layers of one run set them up side by side, and one layer\'s teardown leaves the other\'s', async () => {
    const setup = repoGraphsSetup(ownDisk());
    const component = layer('component');
    const contract = layer('contract');
    const [tearComponent, tearContract] = await Promise.all([setup(component.project), setup(contract.project)]);
    expect(files(component.held()).every(existsSync)).toBe(true);
    expect(files(contract.held()).every(existsSync)).toBe(true);
    await tearComponent();
    expect(files(component.held()).some(existsSync)).toBe(false);
    expect(files(contract.held()).every(existsSync)).toBe(true);
    await tearContract();
    expect(files(contract.held()).some(existsSync)).toBe(false);
  });
});
