import { describe, expect, it } from 'vitest';
import { HOST_ACTIVITIES } from './platform/index.js';
import { checkHostServices, HOST_WORKER_ACTIVITIES, hostActivitiesFor } from './worker-host.js';
import type { HostWorkerSettings } from './platform/index.js';
import { dependenciesOf } from './platform/lib/dependencies.js';
import * as rootNode from './activities/RootNodeActivities.js';
import { DependencyStates } from './platform/index.js';

describe('what the host worker serves in each role', () => {
  it('has every one of its activities in exactly one role\'s list, and no listed activity it lacks', () => {
    const listed = [...HOST_ACTIVITIES.root, ...HOST_ACTIVITIES.instance];
    expect(listed.filter((name, index) => listed.indexOf(name) !== index)).toEqual([]);
    expect([...listed].sort()).toEqual(Object.keys(HOST_WORKER_ACTIVITIES).sort());
  });

  it('serves an instance every step a server order\'s workflow can call', () => {
    const steps = Object.keys(rootNode).filter((name) => name.endsWith('Activity')).sort();
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.filter((name) => !(name in hostActivitiesFor('instance')))).toEqual([]);
  });

  it('serves root its own work and an instance its own', () => {
    expect(Object.keys(hostActivitiesFor('root')).sort()).toEqual([...HOST_ACTIVITIES.root].sort());
    expect(Object.keys(hostActivitiesFor('instance')).sort()).toEqual([...HOST_ACTIVITIES.instance].sort());
  });

  it('checks everything an instance\'s host worker is described as using: OVHcloud\'s API at each host, and the Object Storage of every root it backs up', async () => {
    const settings = { koalaProcess: 'worker-host', telemetry: {}, clusters: { here: { root: false } }, role: { role: 'instance', instance: { id: 'inst-1', rootUrl: 'https://root.example', ownerId: 'owner-1' } } } as unknown as HostWorkerSettings;
    const states = new DependencyStates({ process: 'worker-host', described: dependenciesOf(settings).filter((dependency) => dependency !== 'mongo' && dependency !== 'temporal'), log: () => undefined });
    const asked: string[] = [];
    const ownersAsked: string[] = [];
    try {
      checkHostServices(states, settings, {
        getServerOrders: async (ownerId) => { ownersAsked.push(ownerId); return [{ backups: { state: 'on', said: 'on', at: 'x', repository: 's3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-1' } }] as never; },
      }, (async (input: Parameters<typeof fetch>[0]) => { asked.push(String(input)); return new Response('', { status: 403 }); }) as typeof fetch);
      await states.start();
      expect(states.down()).toEqual([]);
      expect([...asked].sort()).toEqual(['https://api.us.ovhcloud.com/1.0/auth/time', 'https://ca.api.ovh.com/1.0/auth/time', 'https://eu.api.ovh.com/1.0/auth/time', 'https://s3.gra.io.cloud.ovh.net/']);
      expect(ownersAsked).toEqual(['owner-1']);
    } finally {
      states.stop();
    }
  });
});

