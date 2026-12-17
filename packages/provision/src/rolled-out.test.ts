import { describe, expect, it } from 'vitest';
import type { ClusterWatch, Watch } from './informer.js';
import { crdsEstablished, establishedCrds, rolledOut } from './rolled-out.js';

const crd = (name: string, conditions?: Array<{ type: string; status: string; message?: string }>) => ({ metadata: { name }, ...(conditions ? { status: { conditions } } : {}) });

describe('whether the CRDs a step needs are established', () => {
  const judge = crdsEstablished(['prometheusrules.monitoring.coreos.com', 'servicemonitors.monitoring.coreos.com']);

  it('waits while one is not there yet, or has no conditions yet, naming each', () => {
    expect(judge({ items: [crd('prometheusrules.monitoring.coreos.com')] })).toEqual({ waiting: 'prometheusrules.monitoring.coreos.com is not established yet; servicemonitors.monitoring.coreos.com is not there yet' });
  });

  it('is done once every one says Established', () => {
    const established = [{ type: 'NamesAccepted', status: 'True' }, { type: 'Established', status: 'True' }];
    expect(judge({ items: [crd('prometheusrules.monitoring.coreos.com', established), crd('servicemonitors.monitoring.coreos.com', established), crd('other.example.com')] })).toEqual({ done: true });
  });

  it('can never come when the API server refused its names, and says why', () => {
    expect(judge({ items: [crd('prometheusrules.monitoring.coreos.com', [{ type: 'NamesAccepted', status: 'False', message: 'the plural is already taken' }])] }))
      .toEqual({ hopeless: 'prometheusrules.monitoring.coreos.com cannot be established: the plural is already taken' });
  });
});

describe('waiting for the CRDs a step needs on a cluster', () => {
  const CRDS = '/apis/apiextensions.k8s.io/v1/customresourcedefinitions';
  const established = [{ type: 'NamesAccepted', status: 'True' }, { type: 'Established', status: 'True' }];

  const clusterListing = (items: object[]) => {
    const listed: string[] = [];
    const watching: Array<(chunk: string) => void> = [];
    let opened: () => void = () => undefined;
    const watchOpened = new Promise<void>((done) => { opened = done; });
    const cluster: ClusterWatch = {
      kubectl: async (args) => { listed.push(args.join(' ')); return JSON.stringify({ metadata: { resourceVersion: '7' }, items }); },
      watch: async (_path, heard): Promise<Watch> => {
        watching.push(heard);
        opened();
        return { stop: () => undefined, ended: new Promise(() => undefined) };
      },
    };
    return { cluster, listed, watchOpened, heard: (chunk: string) => { for (const heard of watching) heard(chunk); } };
  };

  it('lists the cluster\'s CRDs, says which it waits on, and is done once the watch says each is established', async () => {
    const { cluster, listed, watchOpened, heard } = clusterListing([crd('servicemonitors.monitoring.coreos.com')]);
    const said: string[] = [];
    const done = establishedCrds(cluster, ['servicemonitors.monitoring.coreos.com'], (waiting) => said.push(waiting));
    await watchOpened;
    heard(`${JSON.stringify({ type: 'MODIFIED', object: { ...crd('servicemonitors.monitoring.coreos.com', established), metadata: { name: 'servicemonitors.monitoring.coreos.com', resourceVersion: '8' } } })}\n`);
    expect(await done).toBe(true);
    expect(listed).toEqual([`get --raw=${CRDS}?`]);
    expect(said.join('\n')).toContain('servicemonitors.monitoring.coreos.com is not established yet');
  });

  it('fails, naming the CRD and why, when the API server refused its names', async () => {
    const { cluster } = clusterListing([crd('servicemonitors.monitoring.coreos.com', [{ type: 'NamesAccepted', status: 'False', message: 'the plural is already taken' }])]);
    await expect(establishedCrds(cluster, ['servicemonitors.monitoring.coreos.com'])).rejects.toThrow('servicemonitors.monitoring.coreos.com cannot be established: the plural is already taken');
  });

  it('stops watching when its signal aborts', async () => {
    let stopped = false;
    let opened!: () => void;
    const watchOpened = new Promise<void>((done) => { opened = done; });
    const cluster: ClusterWatch = {
      kubectl: async () => JSON.stringify({ metadata: { resourceVersion: '1' }, items: [] }),
      watch: async (): Promise<Watch> => {
        opened();
        return { stop: () => { stopped = true; }, ended: new Promise(() => undefined) };
      },
    };
    const stop = new AbortController();
    const wait = rolledOut(cluster, 'something', [{ kind: 'Pod', path: '/api/v1/namespaces/nowrinkles/pods' }], () => ({ waiting: 'still rolling' }), undefined, stop.signal);
    await watchOpened;
    stop.abort(new Error('koala is stopping'));
    await expect(wait).rejects.toThrow('koala is stopping');
    expect(stopped).toBe(true);
  });
});
