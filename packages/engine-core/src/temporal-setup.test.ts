import { describe, expect, it } from 'vitest';
import type { Reopening } from './reopening.js';
import { onceNamespaceKnown, readyNamespace, setUpTemporal, untilConnected, untilRegistered, untilServing, untilTemporalSetUp, type DescribedNamespace, type TemporalSetUpAsks } from './temporal-setup.js';

const grpc = (code: number, message: string): Error => Object.assign(new Error(message), { code, details: message, metadata: {} });

function temporalAnswering(answers: { namespace: (() => DescribedNamespace)[]; attributes: (() => Record<string, number>)[]; query?: (() => unknown)[] }) {
  const asked = { namespace: 0, attributes: 0, query: 0 };
  const next = <T>(list: (() => T)[], at: number): T => (list[Math.min(at, list.length - 1)]!)();
  const asks: TemporalSetUpAsks = {
    workflowService: { describeNamespace: async () => next(answers.namespace, asked.namespace++), listWorkflowExecutions: async () => next(answers.query ?? [() => ({ executions: [] })], asked.query++) },
    operatorService: { listSearchAttributes: async () => ({ customAttributes: next(answers.attributes, asked.attributes++) }) },
  };
  return { asks, asked };
}

function askedAgain() {
  let times = 0;
  const again: Reopening = {
    get seconds() { return 5; },
    take: () => 5000,
    atLeast: () => { throw new Error('Temporal\'s setup is never asked to wait a time it was given'); },
    later: () => { throw new Error('the wait is asked again through after()'); },
    after: async () => { times += 1; },
    reset: () => undefined,
  };
  return { again, times: () => times };
}

const REGISTERED = 1;
const DELETED = 3;

const there = () => ({ namespaceInfo: { name: 'default', state: REGISTERED } });

const deletedThere = () => ({ namespaceInfo: { name: 'default', state: DELETED } });

async function waitedThrough(answers: Parameters<typeof temporalAnswering>[0]) {
  const { asks, asked } = temporalAnswering(answers);
  const { again, times } = askedAgain();
  const said: string[] = [];
  await untilTemporalSetUp(asks, 'default', (line) => said.push(line), again);
  return { said, times, asked };
}

describe('waiting for Temporal\'s namespace to be set up', () => {
  it('waits while the namespace is not there or an attribute Koala uses is not listed, saying what is missing, and ends once both are', async () => {
    const { said, times } = await waitedThrough({
      namespace: [() => { throw grpc(5, '5 NOT_FOUND: Namespace default is not found.'); }, there],
      attributes: [() => ({ KoalaOwner: 2 }), () => ({ KoalaOwner: 2, KoalaProject: 2 })],
    });

    expect(said).toEqual([
      'waiting for Temporal\'s namespace default to be set up: the namespace is not there yet',
      'waiting for Temporal\'s namespace default to be set up: KoalaProject is not registered yet',
    ]);
    expect(times()).toBe(2);
  });

  it('waits while Temporal still holds the namespace as deleted, as it is not there yet, and ends once it is set up again', async () => {
    const { said, times } = await waitedThrough({
      namespace: [deletedThere, there],
      attributes: [() => ({ KoalaOwner: 2, KoalaProject: 2 })],
    });

    expect(said).toEqual(['waiting for Temporal\'s namespace default to be set up: the namespace is deleted, and Temporal has not let go of it yet']);
    expect(times()).toBe(1);
  });

  it('waits while Temporal\'s frontend still knows the namespace as deleted where it lists or queries by it, and ends once it does not', async () => {
    const stale = () => { throw grpc(9, '9 FAILED_PRECONDITION: Namespace has invalid state: Deleted. Must be Registered or Deprecated.'); };
    const { said, times } = await waitedThrough({
      namespace: [there],
      attributes: [() => ({ KoalaOwner: 2, KoalaProject: 2 })],
      query: [stale, () => ({ executions: [] })],
    });

    expect(said).toEqual(['waiting for Temporal\'s namespace default to be set up: Temporal\'s frontend still knows the namespace default it deleted']);
    expect(times()).toBe(1);
  });

  it('waits while Temporal lists the attributes but cannot yet use them in a query, and ends once a query by them is answered', async () => {
    const { said, times, asked } = await waitedThrough({
      namespace: [there],
      attributes: [() => ({ KoalaOwner: 2, KoalaProject: 2 })],
      query: [() => { throw grpc(3, '3 INVALID_ARGUMENT: Namespace default has no mapping defined for search attribute KoalaOwner'); }, () => ({ executions: [] })],
    });

    expect(said).toEqual(['waiting for Temporal\'s namespace default to be set up: Temporal lists KoalaOwner and KoalaProject but cannot use them in a query yet']);
    expect(asked.query).toBe(2);
    expect(times()).toBe(1);
  });

  it('waits while Temporal describes the namespace but its other services do not know it yet, as their caches catch up, and ends once they do', async () => {
    const missing = () => { throw grpc(5, '5 NOT_FOUND: Namespace default is not found.'); };
    const { said, times } = await waitedThrough({
      namespace: [there],
      attributes: [missing, () => ({ KoalaOwner: 2, KoalaProject: 2 })],
      query: [missing, () => ({ executions: [] })],
    });

    expect(said).toEqual([
      'waiting for Temporal\'s namespace default to be set up: Temporal describes the namespace but does not know it everywhere yet',
      'waiting for Temporal\'s namespace default to be set up: Temporal describes the namespace but does not know it everywhere yet',
    ]);
    expect(times()).toBe(2);
  });

  it('keeps waiting while Temporal is unavailable, with its reason', async () => {
    const { asks } = temporalAnswering({
      namespace: [() => { throw grpc(14, '14 UNAVAILABLE: No connection established'); }, there],
      attributes: [() => ({ KoalaOwner: 2, KoalaProject: 2 })],
    });
    const { again } = askedAgain();
    const said: string[] = [];

    await untilTemporalSetUp(asks, 'default', (line) => said.push(line), again);

    expect(said).toEqual(['waiting for Temporal\'s namespace default to be set up: it is unavailable: 14 UNAVAILABLE: No connection established']);
  });

  it.each([
    ['once Temporal\'s frontend knows the namespace it just registered, saying it waits until then', grpc(5, '5 NOT_FOUND: Namespace default is not found.'), 'waiting for Temporal\'s frontend to know the namespace default it registered, to add the search attributes Koala uses'],
    ['once Temporal answers again, when it was away as they were added, saying why it waits', grpc(14, '14 UNAVAILABLE: No connection established'), 'waiting to add the search attributes Koala uses to Temporal\'s namespace default: it is unavailable: 14 UNAVAILABLE: No connection established'],
    ['once Temporal\'s frontend lets go of the namespace of that name it deleted, saying it waits until then', grpc(9, '9 FAILED_PRECONDITION: Namespace has invalid state: Deleted. Must be Registered or Deprecated.'), 'waiting for Temporal\'s frontend to let go of the namespace default it deleted, to add the search attributes Koala uses'],
  ])('adds the search attributes %s', async (_when, first, line) => {
    const answers = [() => { throw first; }, () => undefined];
    let added = 0;
    const { again, times } = askedAgain();
    const said: string[] = [];

    await onceNamespaceKnown(async () => { answers[added++]!(); }, 'default', (line) => said.push(line), again);

    expect(said).toEqual([line]);
    expect([added, times()]).toEqual([2, 1]);
  });

  it('ends at once with the reason when adding the search attributes is refused for any other reason', async () => {
    const { again, times } = askedAgain();

    await expect(onceNamespaceKnown(async () => { throw grpc(7, '7 PERMISSION_DENIED: Request unauthorized.'); }, 'default', () => undefined, again)).rejects.toThrow('7 PERMISSION_DENIED');
    expect(times()).toBe(0);
  });

  it('ends at once with the reason when Temporal refuses for good', async () => {
    const { asks, asked } = temporalAnswering({
      namespace: [() => { throw grpc(7, '7 PERMISSION_DENIED: Request unauthorized.'); }],
      attributes: [() => ({})],
    });
    const { again, times } = askedAgain();

    await expect(untilTemporalSetUp(asks, 'default', () => undefined, again)).rejects.toThrow('Temporal\'s namespace default cannot be set up: 7 PERMISSION_DENIED: Request unauthorized.');
    expect(asked.namespace).toBe(1);
    expect(times()).toBe(0);
  });
});

const SERVING = 1;
const NOT_SERVING = 2;

describe('the one setting up Temporal, waiting for Temporal itself to say it serves', () => {
  it('waits while Temporal\'s frontend says it does not serve yet or cannot be reached, saying why, and goes on once it serves', async () => {
    const answers = [() => ({ status: NOT_SERVING }), () => { throw grpc(14, '14 UNAVAILABLE: No connection established'); }, () => ({ status: SERVING })];
    const asked: string[] = [];
    const { again, times } = askedAgain();
    const said: string[] = [];

    await untilServing({ check: async ({ service }) => { asked.push(service); return answers[asked.length - 1]!(); } }, (line) => said.push(line), again);

    expect(said).toEqual([
      'waiting for Temporal\'s frontend to serve: it says it does not serve yet',
      'waiting for Temporal\'s frontend to serve: it is unavailable: 14 UNAVAILABLE: No connection established',
    ]);
    expect(asked).toEqual(Array(3).fill('temporal.api.workflowservice.v1.WorkflowService'));
    expect(times()).toBe(2);
  });

  it('ends at once with the reason when Temporal refuses for good', async () => {
    const { again, times } = askedAgain();

    await expect(untilServing({ check: async () => { throw grpc(7, '7 PERMISSION_DENIED: Request unauthorized.'); } }, () => undefined, again)).rejects.toThrow('Temporal\'s frontend cannot be asked whether it serves: 7 PERMISSION_DENIED');
    expect(times()).toBe(0);
  });

  it('registers the namespace again while Temporal is still starting its own, and goes on once it is registered', async () => {
    const answers = [() => { throw grpc(14, '14 UNAVAILABLE: temporal-system is not ready'); }, () => undefined];
    let registered = 0;
    const { again, times } = askedAgain();
    const said: string[] = [];

    await untilRegistered(async () => { answers[registered++]!(); }, 'default', (line) => said.push(line), again);

    expect(said).toEqual(['waiting to register Temporal\'s namespace default: it is unavailable: 14 UNAVAILABLE: temporal-system is not ready']);
    expect([registered, times()]).toEqual([2, 1]);
  });

  it('ends at once with the reason when registering the namespace is refused for good', async () => {
    const { again, times } = askedAgain();

    await expect(untilRegistered(async () => { throw grpc(7, '7 PERMISSION_DENIED: Request unauthorized.'); }, 'default', () => undefined, again)).rejects.toThrow('Temporal\'s namespace default cannot be registered: 7 PERMISSION_DENIED');
    expect(times()).toBe(0);
  });
});

describe('connecting to a Temporal that is still starting', () => {
  it('asks again while Temporal does not answer yet, saying why, and hands on the connection once it does', async () => {
    const { again, times } = askedAgain();
    const said: string[] = [];
    let tries = 0;
    const connection = await untilConnected(async () => {
      tries += 1;
      if (tries < 3) throw new Error('Failed to connect before the deadline');
      return 'connected';
    }, (line) => said.push(line), again);

    expect(connection).toBe('connected');
    expect(times()).toBe(2);
    expect(said[0]).toContain('waiting for Temporal to answer: its connection did not open yet');
  });

  it('ends at once with the reason when the connection is refused for good', async () => {
    const { again, times } = askedAgain();
    await expect(untilConnected(async () => { throw new Error('the certificate Temporal shows is not signed by this install\'s CA'); }, () => undefined, again))
      .rejects.toThrow('Temporal cannot be reached: the certificate Temporal shows is not signed by this install\'s CA');
    expect(times()).toBe(0);
  });
});

describe('readying Koala\'s namespace on a Temporal', () => {
  const alreadyExists = () => { throw Object.assign(new Error('6 ALREADY_EXISTS: Namespace already exists.'), { code: 6, details: 'Namespace already exists.', metadata: {} }); };

  function temporalAsked(registered: () => unknown = () => ({}), described: (() => unknown)[] = [there]) {
    const asked: string[] = [];
    let registering = 0;
    let describing = 0;
    const registerings = [registered];
    const connection = {
      healthService: { check: async ({ service }: { service: string }) => { asked.push(`health ${service}`); return { status: 1 }; } },
      workflowService: {
        registerNamespace: async ({ namespace }: { namespace: string }) => { asked.push(`register ${namespace}`); return (registerings[registering++] ?? (() => ({})))(); },
        describeNamespace: async ({ namespace }: { namespace: string }) => { asked.push(`describe ${namespace}`); return described[Math.min(describing++, described.length - 1)]!(); },
      },
      operatorService: { addSearchAttributes: async ({ namespace, searchAttributes }: { namespace: string; searchAttributes: Record<string, unknown> }) => { asked.push(`attribute ${Object.keys(searchAttributes).join(',')} on ${namespace}`); return {}; } },
      withApiKey: async <T>(key: string, act: () => Promise<T>) => { asked.push(`as ${key}`); return act(); },
    };
    return { connection: connection as unknown as Parameters<typeof readyNamespace>[0], asked };
  }

  it('asks Temporal whether it serves before registering, registers as the system\'s admin, then adds each attribute as the namespace\'s admin', async () => {
    const temporal = temporalAsked();
    await readyNamespace(temporal.connection, 'default', () => undefined, { system: 'system-key', namespace: 'namespace-key' });
    expect(temporal.asked).toEqual([
      'health temporal.api.workflowservice.v1.WorkflowService',
      'as system-key', 'register default',
      'as namespace-key', 'attribute KoalaOwner on default',
      'as namespace-key', 'attribute KoalaProject on default',
    ]);
  });

  it('takes a namespace already there as registered', async () => {
    const temporal = temporalAsked(alreadyExists);
    await readyNamespace(temporal.connection, 'default', () => undefined);
    expect(temporal.asked.filter((line) => line.startsWith('attribute'))).toEqual(['attribute KoalaOwner on default', 'attribute KoalaProject on default']);
  });

  it('registers again while the namespace of that name Temporal holds is a deleted one, saying it waits, and goes on once it is registered', async () => {
    const temporal = temporalAsked(alreadyExists, [deletedThere]);
    const said: string[] = [];
    await readyNamespace(temporal.connection, 'default', (line) => said.push(line));
    expect(temporal.asked.filter((line) => !line.startsWith('health'))).toEqual([
      'register default', 'describe default',
      'register default',
      'attribute KoalaOwner on default', 'attribute KoalaProject on default',
    ]);
    expect(said).toEqual(['waiting to register Temporal\'s namespace default: the namespace default Temporal holds is deleted, and Temporal has not let go of it yet']);
  });
});

describe('setting Temporal up for Koala', () => {
  const grantIn = (token: string): string => {
    const { sub, permissions } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sub: string; permissions: string[] };
    return `${sub} as ${permissions.join(',')}`;
  };

  function temporalSettingUp() {
    const asked: string[] = [];
    const attributes: Record<string, number> = {};
    let caller = 'no key';
    const connection = {
      healthService: { check: async () => ({ status: 1 }) },
      workflowService: {
        registerNamespace: async ({ namespace }: { namespace: string }) => { asked.push(`${caller} registers ${namespace}`); return {}; },
        describeNamespace: async () => there(),
        listWorkflowExecutions: async () => ({ executions: [] }),
      },
      operatorService: {
        addSearchAttributes: async ({ namespace, searchAttributes }: { namespace: string; searchAttributes: Record<string, number> }) => {
          asked.push(`${caller} adds ${Object.keys(searchAttributes).join(',')} to ${namespace}`);
          Object.assign(attributes, searchAttributes);
          return {};
        },
        listSearchAttributes: async () => ({ customAttributes: attributes }),
      },
      withApiKey: async <T>(key: string, act: () => Promise<T>): Promise<T> => {
        caller = grantIn(key);
        try {
          return await act();
        } finally {
          caller = 'no key';
        }
      },
    };
    return { connection: connection as unknown as Parameters<typeof setUpTemporal>[0], asked };
  }

  it('registers the namespace as an admin of Temporal\'s own, adds Koala\'s attributes as the namespace\'s admin, and ends once Temporal can use them', async () => {
    const temporal = temporalSettingUp();
    await setUpTemporal(temporal.connection, 'koala', 'k'.repeat(64), 'koala-setup', () => undefined);
    expect(temporal.asked).toEqual([
      'koala-setup as temporal-system:admin registers koala',
      'koala-setup as koala:admin adds KoalaOwner to koala',
      'koala-setup as koala:admin adds KoalaProject to koala',
    ]);
  });
});
