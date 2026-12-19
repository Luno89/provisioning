import { describe, expect, it } from 'vitest';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import type { Listener } from '@koala/engine-core/until';
import { scriptedRollout } from '@koala/provision/testing';
import { mongoSays } from '../instances/testing/mongo-says.js';
import type { MongoHeard } from '../instances/index.js';
import { mongoHeard, setupWaitsOn, setupWaitsStep } from './setup-waits.js';

const SETTINGS = { step: 'seed', after: ['luno-move-mongo-1'], podNamespace: 'luno' };

const job = (status: Record<string, unknown>) => ({ items: [{ kind: 'Job', metadata: { name: 'luno-move-mongo-1', namespace: 'luno' }, status }] });

describe('a setup step waiting before it runs, as its Job says it', () => {
  it('says what it waits for, what it still waits for with what it last heard, and when it may run', async () => {
    const said: string[] = [];
    const cluster = scriptedRollout([[job({ active: 1 }), job({ succeeded: 1 })]]);
    await setupWaitsOn(SETTINGS, cluster, mongoSays({ failed: { message: 'connect ECONNREFUSED 10.43.0.9:27017' } }, { answered: true }), (line) => said.push(line));
    expect(said).toEqual([
      '[setup] seed waits for the instance\'s Mongo and for luno-move-mongo-1',
      '[setup] still waiting for the instance\'s Mongo to answer before seed (connect ECONNREFUSED 10.43.0.9:27017)',
      '[setup] still waiting for luno-move-mongo-1 to finish before seed (luno-move-mongo-1: running, not succeeded yet)',
      '[setup] seed may run',
    ]);
  });

  it('says it waits for the instance\'s Mongo alone when it is the first step', async () => {
    const said: string[] = [];
    await setupWaitsOn({ ...SETTINGS, after: [] }, scriptedRollout([[{ items: [] }]]), mongoSays({ answered: true }), (line) => said.push(line));
    expect(said).toEqual(['[setup] seed waits for the instance\'s Mongo', '[setup] seed may run']);
  });

  it('stops naming every setting the chart did not give it, and waits for nothing', async () => {
    const said: string[] = [];
    await expect(setupWaitsStep({ ROLE: 'instance' }, (line) => said.push(line), '/nowhere')).rejects.toThrow(/SETUP_STEP is not set[\s\S]*POD_NAMESPACE is not set[\s\S]*SETUP_AFTER is not set/);
    expect(said).toEqual([]);
  });
});

const heardBy = (source: ReturnType<typeof mongoHeard>) => {
  const heard: MongoHeard[] = [];
  const broke: string[] = [];
  const listener: Listener<MongoHeard> = { change: (state) => { heard.push(state); }, broke: (why) => { broke.push(why); } };
  return { heard, broke, open: () => source(listener) };
};

const heldPace = (): Reopening & { waits: number; asked(nth: number): Promise<() => void> } => {
  const pace = reopening();
  const resumes: Array<() => void> = [];
  const asking = new Map<number, (resume: () => void) => void>();
  const held = {
    get waits() { return resumes.length; },
    get seconds() { return pace.seconds; },
    take: () => pace.take(),
    atLeast: (ms: number) => { pace.atLeast(ms); },
    later: (): never => { throw new Error('the Mongo watch waits through after()'); },
    after: () => new Promise<void>((resume) => {
      resumes.push(resume);
      asking.get(resumes.length)?.(resume);
    }),
    asked: (nth: number) => (resumes[nth - 1] ? Promise.resolve(resumes[nth - 1]!) : new Promise<() => void>((done) => { asking.set(nth, done); })),
    reset: () => { pace.reset(); },
  };
  return held;
};

describe('hearing whether the instance\'s Mongo answers', () => {
  it('says why it cannot be asked at all when its address is not one Mongo takes', async () => {
    const pace = heldPace();
    const mongo = heardBy(mongoHeard('not-a-mongo-address', pace));
    const watching = mongo.open();
    await new Promise((turn) => { setImmediate(turn); });
    expect(mongo.broke).toEqual([expect.stringMatching(/Invalid scheme/)]);
    expect(pace.waits).toBe(0);
    watching.close();
  });

  it('says why the connection could not be made, and tries again only once the wait it was handed is over', async () => {
    const pace = heldPace();
    const mongo = heardBy(mongoHeard('mongodb://127.0.0.1:1/setup?tls=true&tlsCAFile=/nowhere/ca.pem', pace));
    const watching = mongo.open();
    const first = await pace.asked(1);
    expect(mongo.heard).toEqual([{ failed: { code: 'ENOENT', message: expect.stringContaining('/nowhere/ca.pem') as unknown } }]);
    first();
    const second = await pace.asked(2);
    expect(mongo.heard).toHaveLength(2);
    watching.close();
    second();
    expect(pace.waits).toBe(2);
    expect(mongo.broke).toEqual([]);
  });
});
