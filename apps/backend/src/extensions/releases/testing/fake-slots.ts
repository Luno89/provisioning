import { helmSets, slotStateFrom, type OdooRelease, type SlotState } from '../../../releases/lib/odoo-release.js';
import type { ReleaseRunInput, ReleaseTarget } from '../../../releases/lib/release-run.js';
import type { SlotAdapter } from '../adapter.js';
import type { SlotCluster } from '../slot-cluster.js';

export const SHOP_RUN: ReleaseRunInput = {
  ownerId: 'bo', projectId: 'p1', adapter: 'fake',
  target: { clusterId: 'machine-dev', clusterName: 'dev', namespace: 'shop', release: 'shop' },
  build: { releaseId: 'r2', image: 'reg/shop:two', source: { owner: 'bo', repo: 'shop', commit: 'two' } },
};

export const shopRelease = (id: string, extra: Partial<OdooRelease> = {}): OdooRelease => ({ id, ownerId: 'bo', projectId: 'p1', pipelineRunId: id, commit: id === 'r1' ? 'one' : 'two', image: `reg/shop:${id === 'r1' ? 'one' : 'two'}`, state: 'preparing', startedAt: id, updatedAt: id, ...extra });

export interface Acting {
  actions: string[];
  act: (what: string) => Promise<void>;
}

export function acting(breakOn: () => string | undefined): Acting {
  const actions: string[] = [];
  return {
    actions,
    act: async (what) => {
      actions.push(what);
      const breaking = breakOn();
      if (breaking && what.startsWith(breaking)) throw new Error(`${what} broke`);
    },
  };
}

export const fakeSlotAdapter = (act: Acting['act']): SlotAdapter => ({
  id: 'fake',
  title: 'Fake',
  workload: (_target, slot) => `app-${slot}`,
  dataStore: () => 'data',
  sets: ({ image, state, signIn, preview }) => helmSets({ repository: image.split(':')[0]!, state, signIn, preview }),
  chart: (files) => ({ ...files, 'deploy/chart/templates/named-by-the-adapter.yaml': '' }),
  init: async (_c, _t, slot) => { await act(`init ${slot}`); },
  copy: async (_c, _t, from, to) => { await act(`copy ${from}->${to}`); },
  quiet: async (_c, _t, slot) => { await act(`quiet ${slot}`); },
  upgrade: async (_c, _t, slot) => { await act(`upgrade ${slot}`); },
  database: (_t, slot) => ({ pod: 'db-0', user: 'app', database: `db_${slot}` }),
});

type Values = Record<string, unknown>;

function valuesOf(sets: readonly string[]): Values {
  const values: Values = {};
  for (let at = 0; at < sets.length; at += 2) {
    const flag = sets[at];
    const pair = sets[at + 1];
    if ((flag !== '--set-string' && flag !== '--set') || pair === undefined) throw new Error(`helm takes values as --set-string key=value pairs, and was given ${String(flag)} ${String(pair)}`);
    const split = pair.indexOf('=');
    const path = pair.slice(0, split).split('.');
    let into = values;
    for (const key of path.slice(0, -1)) into = (into[key] ??= {}) as Values;
    into[path.at(-1)!] = pair.slice(split + 1);
  }
  return values;
}

const said = (values: Values): string => {
  const state = slotStateFrom(values);
  const signIn = ((values.signIn as Values | undefined)?.checksum as string | undefined) || '-';
  return `live=${state.live} a=${state.tags.a ?? '-'} b=${state.tags.b ?? '-'}${state.preview ? ' preview' : ''} sign-in=${signIn}`;
};

export interface MemorySlotCluster extends SlotCluster {
  charts: string[][];
  seed(target: Pick<ReleaseTarget, 'namespace' | 'release'>, state: SlotState): void;
}

export function memorySlotCluster(act: Acting['act'], own: Partial<Pick<SlotCluster, 'exec' | 'put'>> = {}): MemorySlotCluster {
  const installed = new Map<string, Values>();
  const keyOf = (target: Pick<ReleaseTarget, 'namespace' | 'release'>) => `${target.namespace}/${target.release}`;
  const charts: string[][] = [];
  return {
    charts,
    seed: (target, state) => {
      if (!state.installed) installed.delete(keyOf(target));
      else installed.set(keyOf(target), valuesOf(helmSets({ repository: 'seeded', state, signIn: '', preview: state.preview })));
    },
    state: async (target) => slotStateFrom(installed.get(keyOf(target)) ?? null),
    apply: async (target, source, sets, chart) => {
      const values = valuesOf(sets);
      charts.push(chart ? Object.keys(chart({})) : []);
      await act(`apply ${source.commit} ${said(values)}`);
      installed.set(keyOf(target), values);
    },
    files: async () => [],
    file: async () => null,
    vault: async () => { await act('vault'); },
    waitReady: async (_target, workload) => { await act(`wait ${workload}`); },
    exec: own.exec ?? (async (_target, pod, command) => { await act(`exec ${pod} ${command.join(' ')}`); return ''; }),
    job: async () => undefined,
    scale: async (_target, workload, replicas) => { await act(`scale ${workload} ${replicas}`); },
    put: own.put ?? (async (_target, manifest) => { await act(`put ${String(manifest.kind)}`); }),
    remove: async (_target, kind, name) => { await act(`remove ${kind} ${name}`); },
    running: async () => undefined,
    pipe: async () => '',
    pullAccess: async () => undefined,
  };
}

export const recordedReleases = (records: { get: () => OdooRelease[]; set: (next: OdooRelease[]) => void }) => ({
  list: async () => records.get().map((entry) => ({ ...entry })),
  save: async (saved: OdooRelease) => { records.set([...records.get().filter((entry) => entry.id !== saved.id), saved]); },
});
