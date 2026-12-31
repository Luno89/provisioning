import type { Tier } from '../../lib/timings.js';
import { runReached, type ReachedPlan } from '../reached.js';
import { reachedWorld } from '../reached-world.js';

const layer = (name: Tier, file: string): ReachedPlan['layers'][number] => ({ layer: name, files: [`apps/one/src/${file}`], of: 2, from: [{ by: 'proofs', count: 1 }] });
const plan: ReachedPlan = { placed: [], smoke: [], leftOut: [], beyond: [], suites: [], leftToShip: [], layers: [layer('unit', 'listed.test.mjs'), layer('component', 'breaks.component.test.mjs'), layer('integration', 'after.integration.test.mjs')] };

process.exitCode = await runReached(plan, reachedWorld(new Set(), () => ({ judged: 0, blocking: [], certain: [] }), { root: import.meta.dirname, workspaces: [{ name: 'one', folder: 'apps/one', tsconfig: 'tsconfig.json' }] }));
