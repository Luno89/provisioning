import { describe, expect, it } from 'vitest';
import { setupHistory } from './setup-history.js';

const MONGOD = (pid: number, layer: string): string => `${pid} /home/someone/.cache/mongodb-binaries/mongod-x64-nobara-8.0.38 --port 21134 --dbpath /tmp/koala-tests/94d0f02fc661/247986/mongo-${layer} --replSet rs0 --bind_ip 127.0.0.1 --nounixsocket --wiredTigerCacheSizeGB 0.25 --wiredTigerEngineConfigString file_manager=(close_idle_time=5,close_scan_interval=2)`;
const LEFT_MONGOD = (layer: string): string => [
  `this file left 1 program of its own running after its last afterAll, now killed: ${MONGOD(248832, layer)}`,
  '    at tests/tiers/own-processes.ts:82:9',
  '    82| throw new Error(`this file left`);',
].join('\n');
const K3S_WIPE = [
  'k3s, its node, DNS and add-ons ready (k3s): wiping it failed: a container test started a process (spawn docker); only the layer\'s global setup starts k3s, k3d, docker or temporal, so the real things start once',
  '    at failure (packages/provision/src/steps.ts:60:20)',
].join('\n');
const NO_GRAPH = [
  'the trace of a decision > reads the graph: the repository\'s trace graph was not built for this run: the layer\'s repo-graphs setup (tests/coupling/graph-setup.ts) builds each graph LAYER_GRAPHS names once',
  '    at layerGraphOf (tests/coupling/repo-graph.ts:88:37)',
].join('\n');
const OWN = 'a run that fails > fails on what it expected: expected 2 to be 3 // Object.is equality\n    at apps/frontend/src/x.integration.test.tsx:5:15';

describe('moving the recorded failures that were the layer setup\'s off the files they were recorded against', () => {
  it('moves the leftover layer mongod, the k3s wipe the guard refused and the graph the layer never built to their setup, one failure a run', () => {
    const moved = setupHistory({
      'apps/frontend/src/a.integration.test.tsx': [{ at: '2026-12-15T04:03:31.542Z', why: LEFT_MONGOD('integration') }, { at: '2026-12-14T01:00:00.000Z', why: LEFT_MONGOD('integration') }],
      'apps/backend/src/b.component.test.ts': [{ at: '2026-12-15T04:03:31.542Z', why: LEFT_MONGOD('component') }],
      'tests/lib/c.component.test.ts': [{ at: '2026-12-15T04:03:31.542Z', why: LEFT_MONGOD('component') }],
      'tests/root-steps/packages.container.test.ts': [{ at: '2026-12-15T03:49:18.776Z', why: K3S_WIPE }],
      'apps/backend/src/infrastructure/testing/test-namespaces.container.test.ts': [{ at: '2026-12-15T03:49:18.776Z', why: `${K3S_WIPE}\na test file's namespaces > are removed: ${K3S_WIPE}` }],
      'tests/alignment/trace.component.test.ts': [{ at: '2026-12-15T06:35:51.556Z', why: NO_GRAPH }],
      'tests/alignment/ends.component.test.ts': [{ at: '2026-12-15T06:35:51.556Z', why: NO_GRAPH.slice(NO_GRAPH.indexOf('the repository')) }],
    });
    expect(Object.keys(moved).sort()).toEqual(['setup: apps/backend component', 'setup: apps/backend container', 'setup: apps/frontend integration']);
    expect(moved['setup: apps/frontend integration']).toEqual([
      { at: '2026-12-14T01:00:00.000Z', why: `apps/frontend/src/a.integration.test.tsx: ${LEFT_MONGOD('integration')}` },
      { at: '2026-12-15T04:03:31.542Z', why: `apps/frontend/src/a.integration.test.tsx: ${LEFT_MONGOD('integration')}` },
    ]);
    expect(moved['setup: apps/backend component']).toEqual([
      { at: '2026-12-15T04:03:31.542Z', why: `apps/backend/src/b.component.test.ts: ${LEFT_MONGOD('component')}\ntests/lib/c.component.test.ts: ${LEFT_MONGOD('component')}` },
      { at: '2026-12-15T06:35:51.556Z', why: `tests/alignment/trace.component.test.ts > ${NO_GRAPH}\ntests/alignment/ends.component.test.ts: ${NO_GRAPH.slice(NO_GRAPH.indexOf('the repository'))}` },
    ]);
    expect(moved['setup: apps/backend container']).toEqual([{ at: '2026-12-15T03:49:18.776Z', why: [
      `tests/root-steps/packages.container.test.ts: ${K3S_WIPE}`,
      `apps/backend/src/infrastructure/testing/test-namespaces.container.test.ts: ${K3S_WIPE}`,
      `apps/backend/src/infrastructure/testing/test-namespaces.container.test.ts > a test file's namespaces > are removed: ${K3S_WIPE}`,
    ].join('\n') }]);
  });

  it('keeps against a file what its own code failed on, beside a setup failure of the same run or alone', () => {
    const moved = setupHistory({
      'apps/frontend/src/x.integration.test.tsx': [{ at: '2026-12-15T04:00:00.000Z', why: `${LEFT_MONGOD('integration')}\n${OWN}` }, { at: '2026-12-13T00:00:00.000Z', why: OWN }, { at: '2026-12-12T00:00:00.000Z' }],
      'routes-live': [{ at: '2026-12-12T00:00:00.000Z', why: 'exited with code 1' }],
    });
    expect(moved['apps/frontend/src/x.integration.test.tsx']).toEqual([{ at: '2026-12-15T04:00:00.000Z', why: OWN }, { at: '2026-12-13T00:00:00.000Z', why: OWN }, { at: '2026-12-12T00:00:00.000Z' }]);
    expect(moved['routes-live']).toEqual([{ at: '2026-12-12T00:00:00.000Z', why: 'exited with code 1' }]);
    expect(moved['setup: apps/frontend integration']).toHaveLength(1);
  });

  it('keeps against the file a leftover the file started beside the layer\'s mongod, and a mongod of a place that is not the run\'s layer Mongo', () => {
    const beside = `this file left 2 programs of its own running after its last afterAll, now killed: 1147448 /usr/bin/node --import tsx apps/local-agent/src/index.ts, ${MONGOD(1, 'integration')}`;
    const elsewhere = 'this file left 1 program of its own running after its last afterAll, now killed: 7 /home/someone/.cache/mongodb-binaries/mongod-x64-nobara-8.0.38 --port 1 --dbpath /tmp/own-mongo-xyz --replSet rs0';
    const kept = { 'apps/local-agent/src/agent-program.integration.test.ts': [{ at: '2026-12-04T16:09:03.536Z', why: beside }, { at: '2026-12-05T00:00:00.000Z', why: elsewhere }] };
    expect(setupHistory(kept)).toEqual(kept);
  });

  it('refuses a setup failure recorded against a name in no workspace it knows, rather than guess whose layer it was', () => {
    expect(() => setupHistory({ 'scripts/x.integration.test.ts': [{ at: '2026-12-15T00:00:00.000Z', why: LEFT_MONGOD('integration') }] })).toThrow('scripts/x.integration.test.ts is in no workspace whose layers record failures, so its setup cannot be named');
  });
});
