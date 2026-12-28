import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import { run } from '@koala/cli/run';
import { loadCliConfig, saveCliConfig } from '@koala/cli/cli-config';
import { stoppedByPerson } from '@koala/cli/stopping';
import { scratchFolder } from '@koala/engine-core/files';
import { oneAtATime } from '@koala/engine-core/one-at-a-time';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { sessionView, type Principal } from '../../platform/lib/permissions.js';
import { InstanceReach } from './InstanceReach.js';
import { instancesRouter } from '../routes/instances.js';
import { rootTokenOf } from '../wiring/sign-in.js';
import { InstanceWatchSetting } from './InstanceWatchSetting.js';
import { InstanceUpdates } from './InstanceUpdates.js';
import { appSignInThroughRoot, joinedProject, machinesThroughRoot, rootSignInWorld, runBearersThroughRoot, runTokensThroughRoot, signingInThroughRoot, sessionsThroughRoot, logoutKeptFromAPrivateAddress, type Served } from '../testing/root-sign-in-behaviour.js';
import { allowedAtRoot, allowedOnTheDevicePage, browserOf, rootServesTheCli, theCliThroughRoot } from '../testing/cli-through-root.js';

const freshInstanceDb = await emptiedEachTime();
const freshRootDb = await emptiedEachTime();

interface Listening extends Served { server: http.Server }

async function serve(): Promise<Listening> {
  const app = express();
  const server = http.createServer((req, res) => { app(req, res); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, app };
}

const world = rootSignInWorld<Listening>({
  databases: { root: freshRootDb, instance: freshInstanceDb },
  serve: () => serve(),
  reach: () => new InstanceReach({ open: true }),
  alias: (root) => root.url.replace('127.0.0.1', 'localhost'),
  revokedAt: () => new Date().toISOString(),
  goDown: async (served) => { await new Promise((resolve) => served.server.close(resolve)); },
  comeBack: async (served) => { await new Promise<void>((resolve) => served.server.listen(Number(new URL(served.url).port), '127.0.0.1', resolve)); },
});

afterEach(async () => {
  await new Promise((resolve) => world.root.server.close(resolve));
  await new Promise((resolve) => world.instance.server.close(resolve));
  await new Promise((resolve) => world.app.server.close(resolve));
});

describe('signing in on an instance through root\'s OpenID provider', () => {
  signingInThroughRoot(world);
  runTokensThroughRoot(world);
  runBearersThroughRoot(world);

  it('in production never sends a logout to an address the instance made up on this machine or a private network', async () => {
    await logoutKeptFromAPrivateAddress(world, new InstanceReach({ open: false, domain: 'koala.dev' }));
  });

  sessionsThroughRoot(world);
});

describe('machines as clients of root', () => {
  machinesThroughRoot(world);
});

describe('signing in to an app through root, by who it is shared with', () => {
  appSignInThroughRoot(world);
});

describe('what an instance asks root for with what root signed', () => {

  it('lets the instance\'s own clients ask root about its watch and its updates with its service token', async () => {
    world.root.app.use('/api/instances', express.json(), instancesRouter({ instances: world.rootService, chart: async () => '' }));
    world.signIn.keepRegistering(() => undefined);
    const asInstance = { rootUrl: world.root.url, instanceId: 'inst-u1', token: rootTokenOf(world.signIn)! };
    expect(await new InstanceWatchSetting(asInstance).read()).toMatchObject({ notifyWhenUnreachable: true });
    expect(await new InstanceWatchSetting(asInstance).set(false)).toMatchObject({ notifyWhenUnreachable: false });
    const updates = new InstanceUpdates(asInstance, async () => { throw new Error('this instance was installed without a check-in, so nothing reads its jobs'); });
    expect(await updates.view()).toMatchObject({ auto: true });
    expect(await updates.findings()).toEqual({ findings: [] });
    await expect(new InstanceWatchSetting({ ...asInstance, instanceId: 'inst-other' }).read()).rejects.toMatchObject({ status: 401 });
  });

});

theCliThroughRoot(world);

describe('the koala command against a real root and a real Koala', () => {
  let folder: string;
  let said: string[];
  let warned: string[];
  beforeEach(() => { [folder, said, warned] = [path.join(scratchFolder('koala-cli'), 'koala'), [], []]; });
  afterEach(() => { rmSync(path.dirname(folder), { recursive: true, force: true }); });

  const pollsQuickly: typeof fetch = async (input, init) => {
    const answer = await fetch(input, init);
    return String(input).endsWith('/device/auth') ? Response.json({ ...await answer.json() as object, interval: 0.02 }) : answer;
  };
  const koala = (argv: string[], over: { openBrowser?: (url: string) => Promise<void>; say?: (line: string) => void } = {}): Promise<number> => run(argv, {
    folder, reach: pollsQuickly, alone: oneAtATime, now: () => Date.now(),
    say: over.say ?? ((line) => said.push(line)), warn: (line) => warned.push(line),
    openBrowser: over.openBrowser ?? (async () => { throw new Error('there is no browser here'); }),
    stoppable: stoppedByPerson,
  });
  const browserOpens = (person: string) => async (url: string): Promise<void> => {
    const back = await allowedAtRoot(await browserOf(world, person), url);
    void fetch(back.url).then((answer) => answer.text()).then((shown) => said.push(`browser: ${shown}`));
  };
  const allowing = (person: string) => {
    let allowed: Promise<unknown> = Promise.resolve();
    return {
      say: (line: string): void => {
        said.push(line);
        const page = /open (http\S+user_code=\S+)/.exec(line)?.[1];
        if (page) allowed = browserOf(world, person).then((jar) => allowedOnTheDevicePage(jar, page));
      },
      done: () => allowed,
    };
  };
  const signedInAs = async (person: string): Promise<void> => {
    expect(await koala(['login', '--root', world.root.url], { openBrowser: browserOpens(person) })).toBe(0);
    said = [];
  };

  it('signs a person in through their browser, and both the browser and the terminal say who', async () => {
    rootServesTheCli(world);
    expect([await koala(['login', '--root', `${world.root.url}/`], { openBrowser: browserOpens('u1') }), warned]).toEqual([0, []]);
    expect(said).toContain(`Signed in to ${world.root.url} as u1@example.com.`);
    await expect.poll(() => said).toContain('browser: You are signed in as u1@example.com. You can close this tab and go back to your terminal.');
    said = [];
    expect(await koala(['whoami'])).toBe(0);
    expect(said).toEqual([`u1@example.com, signed in at ${world.root.url}`, `* ${world.instance.url}  yours`]);
  });

  it.each([['when asked to', ['--device']], ['when no browser opens', []]])('signs a person in with a code on another device, %s', async (_when, flags) => {
    const person = allowing('u1');
    expect(await koala(['login', '--root', world.root.url, ...flags], { say: person.say })).toBe(0);
    await person.done();
    expect(said.at(-1)).toBe(`Signed in to ${world.root.url} as u1@example.com.`);
    expect(warned).toEqual(flags.length ? [] : ['No browser opened here (there is no browser here), so sign in with a code instead.']);
  });

  it('acts on a Koala shared with the person as themselves, and stops at once when they are taken off it', async () => {
    rootServesTheCli(world);
    world.instance.app.get('/api/auth/me', (req, res) => {
      const signed = req as unknown as { user: { id: string; email: string }; principal: Principal };
      res.json(sessionView(signed.user, signed.principal, { holdsAccounts: false, instanceOwnerId: 'u1' }));
    });
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    await signedInAs('u2');
    expect(await koala(['use', world.instance.url])).toBe(0);
    expect(await koala(['status'])).toBe(0);
    expect(said.slice(-2)).toEqual([`${world.instance.url}  shared by u1@example.com: p1`, 'signed in there as u2@example.com']);
    const [share] = await world.rootDb.accounts.shares({ personId: 'u2' });
    await world.rootDb.accounts.removeShare(share!);
    expect(await koala(['status'])).toBe(1);
    expect(warned).toEqual(['the Koala you chose is no longer yours or shared with you; choose another with koala use']);
  });

  it('renews a sign-in once for two commands at once, and both go on', async () => {
    rootServesTheCli(world);
    await signedInAs('u1');
    await saveCliConfig(folder, { ...(await loadCliConfig(folder))!, expiresAtMs: 0 });
    expect(await Promise.all([koala(['use']), koala(['use']), koala(['use'])])).toEqual([0, 0, 0]);
    await saveCliConfig(folder, { ...(await loadCliConfig(folder))!, expiresAtMs: 0 });
    expect(await koala(['use'])).toBe(0);
  });

  it('signs out at root, and says so truthfully when root cannot be reached, so it can be tried again', async () => {
    rootServesTheCli(world);
    await signedInAs('u1');
    const held = (await loadCliConfig(folder))!;
    await world.goDown(world.root);
    expect(await koala(['logout'])).toBe(1);
    expect(warned.join()).toContain('you are still signed in');
    await world.comeBack(world.root);
    expect(await koala(['logout'])).toBe(0);
    expect(said).toEqual([`Signed out u1@example.com: ${world.root.url} has ended this sign-in.`]);
    await saveCliConfig(folder, held);
    warned = [];
    expect(await koala(['whoami'])).toBe(1);
    expect(warned.join()).toContain('this sign-in of the CLI has ended at root; run koala login again');
  });

  it('ends the sign-in it replaces when a person signs in again', async () => {
    await signedInAs('u1');
    const before = (await loadCliConfig(folder))!;
    await signedInAs('u2');
    expect((await world.rootDb.instances.oidcGrantsOf('u1')).filter((grant) => grant.clientId === 'koala-cli')).toEqual([]);
    expect(before.person.id).toBe('u1');
    expect((await loadCliConfig(folder))?.person.id).toBe('u2');
  });

  it('is signed out by signing out everywhere in the browser, and says so at its next command', async () => {
    rootServesTheCli(world);
    await signedInAs('u1');
    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), because: 'signed-out-everywhere' });
    expect(await koala(['use'])).toBe(1);
    expect(warned.join()).toContain('has ended at root; run koala login again');
  });
});
