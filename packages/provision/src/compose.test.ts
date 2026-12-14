import { describe, expect, it } from 'vitest';
import { fakeCommands, type Answer } from '../testing/fake-commands.js';
import { memoryReporter } from '../testing/memory-reporter.js';
import type { Command } from './commands.js';
import { composedEnvironment, composeEndedSince, composeRestarts, composeStep, type ComposeProject } from './compose.js';
import { runSteps, type StepState } from './steps.js';
import { stepFailureOf } from '../testing/step-failure.js';
import { pacedBy, type Probing } from '@koala/engine-core/probed';

const PROJECT: ComposeProject = { program: ['docker', 'compose'], files: ['/repo/docker-compose.mongo.yml'], project: 'koala-test' };
const instant: Probing = { pace: pacedBy(async () => undefined) };
const BASE = ['compose', '-p', 'koala-test', '-f', '/repo/docker-compose.mongo.yml'];

interface Container { state: string; exitCode?: number; hash: string; oneShot?: boolean; id?: string; restarts?: number }

interface Host {
  configured: Record<string, string>;
  environment?: Record<string, Record<string, string>>;
  containers: Record<string, Container>;
  logs?: string;
  upFails?: boolean;
  afterUp?: (host: Host, args: readonly string[]) => void;
  onPs?: (host: Host) => void;
}

const said = (command: Command): string[] => (command.args ?? []).slice(BASE.length);

const docker = (host: Host) => fakeCommands((command): Answer | undefined => {
  const [inspect, ...asked] = command.args ?? [];
  if (command.command === 'docker' && inspect === 'inspect') {
    const ids = asked.filter((arg) => !arg.startsWith('--') && !arg.includes('{{'));
    return { stdout: Object.values(host.containers).filter((c) => c.id !== undefined && ids.includes(c.id)).map((c) => `${c.id}0000 ${c.restarts ?? 0}\n`).join('') };
  }
  if (command.command !== 'docker' || JSON.stringify((command.args ?? []).slice(0, BASE.length)) !== JSON.stringify(BASE)) return undefined;
  const [verb, ...rest] = (command.args ?? []).slice(BASE.length);
  if (verb === 'config' && rest.join(' ') === '--format json') return { stdout: JSON.stringify({ services: Object.fromEntries(Object.entries(host.environment ?? {}).map(([service, environment]) => [service, { environment }])) }) };
  if (verb === 'config') return { stdout: Object.entries(host.configured).map(([service, hash]) => `${service} ${hash}\n`).join('') };
  if (verb === 'ps') host.onPs?.(host);
  if (verb === 'ps') return { stdout: Object.entries(host.containers).map(([service, c]) => `${service}\t${c.state}\t${c.exitCode ?? 0}\t${c.hash}\t${c.oneShot ? 'true' : ''}\t${c.id ?? ''}\n`).join('') };
  if (verb === 'up') {
    if (host.upFails) return { code: 1, stderr: 'Error response from daemon: port is already allocated\n' };
    host.afterUp?.(host, rest);
    return { stderr: ' Container koala-test-mongodb-1  Started\n' };
  }
  if (verb === 'logs') return { stdout: host.logs ?? '' };
  return undefined;
});

const verbs = (ran: Command[]): string[] => ran.map((command) => said(command).join(' '));

const answering = (answers: StepState[]): (() => Promise<StepState>) => async () => answers.shift() ?? { done: true };

describe('a service started through its compose file', () => {
  it('is left alone when every service runs with the compose file\'s settings and answers', async () => {
    const commands = docker({ configured: { mongodb: 'h1' }, containers: { mongodb: { state: 'running', hash: 'h1' } } });
    const reporter = memoryReporter();
    await runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers: answering([{ done: true }]) })], { commands, probing: instant }, reporter);
    expect(reporter.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
    expect(verbs(commands.ran)).not.toContain('up -d');
  });

  it('is started when it has no container, and is done once it answers', async () => {
    const host: Host = { configured: { mongodb: 'h1' }, containers: {}, afterUp: (h) => { h.containers['mongodb'] = { state: 'running', hash: 'h1' }; } };
    const commands = docker(host);
    const reporter = memoryReporter();
    const answers = answering([{ done: false, why: 'not a replica set member yet' }, { done: true }, { done: true }]);
    await runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers })], { commands, probing: instant }, reporter);
    expect(verbs(commands.ran)).toContain('up -d');
    expect(reporter.reported.at(-1)).toEqual({ kind: 'done', id: 'mongo' });
    expect(reporter.linesOf('mongo')).toContain(' Container koala-test-mongodb-1  Started');
  });

  it('waits through a refused connection while it comes up, as a dependency that is not there yet', async () => {
    const host: Host = { configured: { mongodb: 'h1' }, containers: {}, afterUp: (h) => { h.containers['mongodb'] = { state: 'running', hash: 'h1' }; } };
    let asked = 0;
    const answers = async (): Promise<StepState> => {
      asked += 1;
      if (asked < 3) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      return { done: true };
    };
    await runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers })], { commands: docker(host), probing: instant }, memoryReporter());
    expect(asked).toBeGreaterThanOrEqual(3);
  });

  it('waits through a connection that does not open yet while it starts, saying what the connection said, and ends answered', async () => {
    const host: Host = { configured: { temporal: 't' }, containers: {}, afterUp: (h) => { h.containers['temporal'] = { state: 'running', hash: 't' }; } };
    const waited: string[] = [];
    let asked = 0;
    const answers = async (): Promise<StepState> => {
      asked += 1;
      if (asked <= 12) throw new Error('Failed to connect before the deadline');
      return { done: true };
    };
    const reporter = memoryReporter();
    await runSteps([composeStep({ id: 'temporal', title: 'Temporal', compose: PROJECT, answers })], { commands: docker(host), probing: { ...instant, say: (_what, last) => { waited.push(last); } } }, reporter);
    expect(asked).toBeGreaterThan(12);
    expect(reporter.reported.at(-1)).toEqual({ kind: 'done', id: 'temporal' });
    expect(waited[0]).toContain('Failed to connect before the deadline');
  });

  it('fails with the exit and the log tail when its container exits while its connection never opened', async () => {
    let asked = 0;
    const host: Host = {
      configured: { temporal: 't' },
      containers: {},
      logs: 'temporal-1  | unable to start: listen tcp :7233: bind: address already in use\n',
      afterUp: (h) => { h.containers['temporal'] = { state: 'running', hash: 't' }; },
      onPs: (h) => { if (asked === 3) h.containers['temporal'] = { state: 'exited', exitCode: 1, hash: 't' }; },
    };
    const answers = async (): Promise<StepState> => {
      asked += 1;
      throw new Error('Failed to connect before the deadline');
    };
    const commands = docker(host);
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'temporal', title: 'Temporal', compose: PROJECT, answers })], { commands, probing: instant }, memoryReporter()));
    expect(failure.why).toContain('Temporal to answer: temporal exited with 1');
    expect(failure.tail).toContain('temporal-1  | unable to start: listen tcp :7233: bind: address already in use');
    expect(asked).toBe(3);
  });

  it('is started again with its new settings when its container runs with older ones', async () => {
    const host: Host = { configured: { mongodb: 'new' }, containers: { mongodb: { state: 'running', hash: 'old' } }, afterUp: (h) => { h.containers['mongodb'] = { state: 'running', hash: 'new' }; } };
    const commands = docker(host);
    const reporter = memoryReporter();
    await runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers: answering([]) })], { commands, probing: instant }, reporter);
    expect(verbs(commands.ran)).toContain('up -d');
    expect(reporter.reported.at(-1)).toEqual({ kind: 'done', id: 'mongo' });
  });

  it('is made again when it runs as configured but does not answer, rather than waited on unchanged', async () => {
    const host: Host = { configured: { mongodb: 'h1' }, containers: { mongodb: { state: 'running', hash: 'h1' } } };
    const commands = docker(host);
    const reporter = memoryReporter();
    await runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers: answering([{ done: false, why: 'its certificate is not the one its CA signed' }, { done: false, why: 'its certificate is not the one its CA signed' }]) })], { commands, probing: instant }, reporter);
    expect(verbs(commands.ran)).toContain('up -d --force-recreate');
    expect(reporter.linesOf('mongo')[0]).toBe('Mongo runs with the compose file\'s settings but does not answer (its certificate is not the one its CA signed), so its containers are made again');
  });

  it('fails with the exit and the log tail of a container that exited for good, never waiting on it', async () => {
    const host: Host = {
      configured: { postgresql: 'p', temporal: 't' },
      containers: { postgresql: { state: 'running', hash: 'p' } },
      logs: 'temporal-1  | unable to start: sql schema version compatibility check failed\n',
      afterUp: (h) => { h.containers['temporal'] = { state: 'exited', exitCode: 1, hash: 't' }; },
    };
    const commands = docker(host);
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'temporal', title: 'Temporal', compose: PROJECT, answers: answering([]) })], { commands, probing: instant }, memoryReporter()));
    expect(failure.why).toContain('Temporal to answer: temporal exited with 1');
    expect(failure.tail).toContain('temporal-1  | unable to start: sql schema version compatibility check failed');
    expect(verbs(commands.ran)).toContain('logs --no-color --tail 40 temporal');
  });

  it('names the last lines its container said in the reason it exited, so the failure says why without its log', async () => {
    const host: Host = {
      configured: { mongodb: 'm' },
      containers: {},
      logs: ['mongodb-1  | MongoDB init process complete; ready for start up.', 'mongodb-1  | ', ...Array.from({ length: 5 }, (_, n) => `mongodb-1  | line ${n}`), 'mongodb-1  | Error setting up listener: 0.0.0.0:27017 :: caused by :: setup bind :: caused by :: Address already in use', ''].join('\n'),
      afterUp: (h) => { h.containers['mongodb'] = { state: 'exited', exitCode: 48, hash: 'm' }; },
    };
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers: answering([]) })], { commands: docker(host), probing: instant }, memoryReporter()));
    expect(failure.why).toContain('mongodb exited with 48 (last said: mongodb-1  | line 1 | mongodb-1  | line 2 | mongodb-1  | line 3 | mongodb-1  | line 4 | mongodb-1  | Error setting up listener: 0.0.0.0:27017 :: caused by :: setup bind :: caused by :: Address already in use)');
  });

  it('names the last lines its container said when it keeps exiting as it starts', async () => {
    const host: Host = {
      configured: { mongodb: 'm' },
      containers: { mongodb: { state: 'running', hash: 'old', id: 'c1', restarts: 0 } },
      logs: 'mongodb-1  | Error setting up listener: Address already in use\n',
      afterUp: (h) => { h.containers['mongodb'] = { state: 'restarting', hash: 'm', id: 'c1', restarts: 1 }; },
    };
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers: answering([]) })], { commands: docker(host), probing: instant }, memoryReporter()));
    expect(failure.why).toContain('mongodb keeps exiting as it starts (last said: mongodb-1  | Error setting up listener: Address already in use)');
  });

  it('counts a service its compose file marks one-shot as done once it ran to completion, while the services that waited on it run', async () => {
    const host: Host = {
      configured: { postgresql: 'p', 'temporal-schema': 's', temporal: 't' },
      containers: { postgresql: { state: 'running', hash: 'p' }, 'temporal-schema': { state: 'exited', exitCode: 0, hash: 's', oneShot: true }, temporal: { state: 'running', hash: 't' } },
    };
    const commands = docker(host);
    const reporter = memoryReporter();
    await runSteps([composeStep({ id: 'temporal', title: 'Temporal', compose: PROJECT, answers: answering([]) })], { commands, probing: instant }, reporter);
    expect(reporter.reported.at(-1)).toEqual({ kind: 'already-done', id: 'temporal' });
    expect(verbs(commands.ran).some((verb) => verb.startsWith('up'))).toBe(false);
  });

  it('fails with the exit and the log tail of a one-shot service that did not complete', async () => {
    const host: Host = {
      configured: { postgresql: 'p', 'temporal-schema': 's', temporal: 't' },
      containers: { postgresql: { state: 'running', hash: 'p' } },
      logs: 'temporal-schema-1  | Temporal\'s database temporal is at schema 1.99, past what this Temporal knows (1.19)\n',
      afterUp: (h) => { h.containers['temporal-schema'] = { state: 'exited', exitCode: 1, hash: 's', oneShot: true }; },
    };
    const commands = docker(host);
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'temporal', title: 'Temporal', compose: PROJECT, answers: answering([]) })], { commands, probing: instant }, memoryReporter()));
    expect(failure.why).toContain('temporal-schema exited with 1');
    expect(failure.tail).toContain('temporal-schema-1  | Temporal\'s database temporal is at schema 1.99, past what this Temporal knows (1.19)');
  });

  it('keeps waiting while a container is restarting, which Docker does on its own', async () => {
    let listed = 0;
    const host: Host = {
      configured: { mongodb: 'h1' },
      containers: {},
      afterUp: (h) => { h.containers['mongodb'] = { state: 'restarting', exitCode: 1, hash: 'h1' }; },
      onPs: (h) => {
        listed += 1;
        if (listed === 5) h.containers['mongodb'] = { state: 'running', hash: 'h1' };
      },
    };
    const reporter = memoryReporter();
    await runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers: answering([]) })], { commands: docker(host), probing: instant }, reporter);
    expect(listed).toBeGreaterThanOrEqual(5);
    expect(reporter.reported.at(-1)).toEqual({ kind: 'done', id: 'mongo' });
  });

  it('fails with the log tail of a container that keeps exiting as it starts, though Docker keeps starting it again', async () => {
    let listed = 0;
    const host: Host = {
      configured: { temporal: 't' },
      containers: { temporal: { state: 'running', hash: 't', id: 'old', restarts: 15 } },
      logs: 'temporal-1  | Unable to start server. Error: failed to start service worker: context deadline exceeded\n',
      afterUp: (h) => { h.containers['temporal'] = { state: 'running', hash: 't', id: 'new', restarts: 0 }; },
      onPs: (h) => {
        listed += 1;
        const own = h.containers['temporal']!;
        if (own.id === 'new' && listed % 2 === 0) h.containers['temporal'] = { ...own, restarts: (own.restarts ?? 0) + 1 };
      },
    };
    const answers = async (): Promise<StepState> => ({ done: false, why: 'its system worker polls none of its queues yet' });
    const commands = docker(host);
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'temporal', title: 'Temporal', compose: PROJECT, answers })], { commands, probing: instant }, memoryReporter()));
    expect(failure.why).toContain('Temporal to answer: temporal keeps exiting as it starts');
    expect(failure.tail).toContain('temporal-1  | Unable to start server. Error: failed to start service worker: context deadline exceeded');
    expect(verbs(commands.ran)).toContain('up -d --force-recreate');
  });

  it('fails with the log tail the first time a container exits as it starts and Docker starts it again', async () => {
    const host: Host = {
      configured: { mongodb: 'h1' },
      containers: {},
      logs: 'mongodb-1  | exiting: replica set config invalid\n',
      afterUp: (h) => { h.containers['mongodb'] = { state: 'running', hash: 'h1', id: 'm', restarts: 0 }; },
      onPs: (h) => { if (h.containers['mongodb'] !== undefined) h.containers['mongodb'] = { state: 'running', hash: 'h1', id: 'm', restarts: 1 }; },
    };
    const answers = async (): Promise<StepState> => ({ done: false, why: 'not a replica set member yet' });
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers })], { commands: docker(host), probing: instant }, memoryReporter()));
    expect(failure.why).toContain('mongodb keeps exiting as it starts');
    expect(failure.tail).toContain('mongodb-1  | exiting: replica set config invalid');
  });

  it('fails at once on an answer that says it can never come, with that reason', async () => {
    const host: Host = { configured: { mongodb: 'h1' }, containers: {}, afterUp: (h) => { h.containers['mongodb'] = { state: 'running', hash: 'h1' }; } };
    let asked = 0;
    const answers = async (): Promise<StepState> => {
      asked += 1;
      throw Object.assign(new Error('Authentication failed'), { response: { status: 401 } });
    };
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers })], { commands: docker(host), probing: instant }, memoryReporter()));
    expect(failure.why).toContain('it refused the request (401)');
    expect(asked).toBe(1);
  });

  it('fails with compose\'s own words when compose cannot start it', async () => {
    const failure = await stepFailureOf(runSteps([composeStep({ id: 'mongo', title: 'Mongo', compose: PROJECT, answers: answering([]) })], { commands: docker({ configured: { mongodb: 'h1' }, containers: {}, upFails: true }), probing: instant }, memoryReporter()));
    expect(failure.why).toContain('up -d exited with 1');
    expect(failure.tail).toContain('Error response from daemon: port is already allocated');
  });

  it('runs compose as the program it was given, without a project name when none is given', async () => {
    const commands = fakeCommands((command) => {
      if (command.command !== '/repo/bin/docker-compose') return undefined;
      const args = command.args ?? [];
      if (args.includes('config')) return { stdout: 'headscale h\n' };
      if (args.includes('ps')) return { stdout: 'headscale\trunning\t0\th\n' };
      return undefined;
    });
    await runSteps([composeStep({ id: 'headscale', title: 'Headscale', compose: { program: ['/repo/bin/docker-compose'], files: ['/repo/docker-compose.headscale.yml'] }, answers: answering([]) })], { commands, probing: instant }, memoryReporter());
    expect(commands.ran[0]).toMatchObject({ command: '/repo/bin/docker-compose', args: ['-f', '/repo/docker-compose.headscale.yml', 'config', '--hash', '*'] });
  });
});

describe('whether a project\'s services ended for good since their restarts were read', () => {
  const quietly = { line: () => undefined };

  it('reads how often each container restarted, by its id', async () => {
    const commands = docker({ configured: { mongodb: 'm', temporal: 't' }, containers: { mongodb: { state: 'running', hash: 'm', id: 'c1', restarts: 3 }, temporal: { state: 'running', hash: 't', id: 'c2', restarts: 0 } } });
    expect(await composeRestarts({ commands }, PROJECT)).toEqual(new Map([['c1', 3], ['c2', 0]]));
  });

  it('finds nothing ended while every service runs as often restarted as when read', async () => {
    const host: Host = { configured: { mongodb: 'm' }, containers: { mongodb: { state: 'running', hash: 'm', id: 'c1', restarts: 3 } } };
    const before = await composeRestarts({ commands: docker(host) }, PROJECT);
    expect(await composeEndedSince({ commands: docker(host) }, PROJECT, before, quietly)).toBeUndefined();
  });

  it('names a service restarted since, with its last lines', async () => {
    const host: Host = { configured: { mongodb: 'm' }, containers: { mongodb: { state: 'restarting', hash: 'm', id: 'c1', restarts: 3 } }, logs: 'mongodb-1  | cannot create /tmp/mongo-keyfile: Permission denied\n' };
    const before = await composeRestarts({ commands: docker(host) }, PROJECT);
    host.containers['mongodb'] = { state: 'restarting', hash: 'm', id: 'c1', restarts: 4 };
    expect(await composeEndedSince({ commands: docker(host) }, PROJECT, before, quietly)).toBe('mongodb keeps exiting as it starts (last said: mongodb-1  | cannot create /tmp/mongo-keyfile: Permission denied)');
  });

  it('names a service that exited and is not started again, with its exit and last lines', async () => {
    const host: Host = { configured: { mongodb: 'm' }, containers: { mongodb: { state: 'exited', exitCode: 2, hash: 'm', id: 'c1', restarts: 0 } }, logs: 'mongodb-1  | Permission denied\n' };
    expect(await composeEndedSince({ commands: docker(host) }, PROJECT, new Map([['c1', 0]]), quietly)).toBe('mongodb exited with 2 (last said: mongodb-1  | Permission denied)');
  });
});

describe('what compose gives a service in its environment', () => {
  it('is read from compose itself, with every default and env file it applies, so nothing else keeps a copy', async () => {
    const commands = docker({ configured: {}, containers: {}, environment: { mongodb: { MONGO_INITDB_ROOT_USERNAME: 'admin', MONGO_INITDB_ROOT_PASSWORD: 'from-compose' } } });
    expect(await composedEnvironment({ commands }, PROJECT, 'mongodb')).toEqual({ MONGO_INITDB_ROOT_USERNAME: 'admin', MONGO_INITDB_ROOT_PASSWORD: 'from-compose' });
  });

  it('refuses, naming the service and the files, when compose has no such service', async () => {
    const commands = docker({ configured: {}, containers: {}, environment: {} });
    await expect(composedEnvironment({ commands }, PROJECT, 'mongodb')).rejects.toThrow('compose has no service mongodb in /repo/docker-compose.mongo.yml');
  });
});
