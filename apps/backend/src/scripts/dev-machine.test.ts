import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEV } from '../instances/index.js';
import { koalaHereText } from '@koala/engine-core/koala-here';
import { devOwner, devMachineReady, joinedAt, reportDevFailure, revisionArgOf, type JoinPlaces } from './dev-machine.js';

const ROOT = 'http://root.koala.test';

function rootSigningIn(registering: { status: number; said: string } = { status: 201, said: '{}' }) {
  const registered: unknown[] = [];
  const signedIn: unknown[] = [];
  const send: typeof fetch = async (url, init) => {
    const at = new URL(String(url));
    if (at.pathname === '/api/auth/register') {
      registered.push(JSON.parse(String(init?.body)));
      return new Response(registering.said, { status: registering.status });
    }
    if (at.pathname === '/api/auth/oidc/start') return new Response(null, { status: 302, headers: { location: '/sign-in?resume=/oidc/r1' } });
    if (at.pathname === '/oidc/r1/login') {
      signedIn.push(JSON.parse(String(init?.body)));
      return Response.json({ next: '/oidc/r1/done' });
    }
    if (at.pathname === '/oidc/r1/done') return new Response(null, { status: 302, headers: { location: '/#signed-in', 'set-cookie': 'koala_sid=session-1; Path=/; HttpOnly' } });
    return new Response('not here', { status: 404 });
  };
  return { send, registered, signedIn };
}

async function ownerFile(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'koala-dev-owner-'));
  return join(folder, 'owner.json');
}

describe('the owner npm run dev signs in as', () => {
  it('signs up on root with the setup code the first time, keeps the password only its owner reads, and signs in', async () => {
    const root = rootSigningIn();
    const file = await ownerFile();
    const said: string[] = [];
    expect(await devOwner({ rootApi: ROOT, file, say: (line) => said.push(line), send: root.send }, 'setup-code')).toBe('koala_sid=session-1');
    const kept = JSON.parse(await readFile(file, 'utf8')) as { email: string; password: string };
    expect(kept.email).toBe(DEV.ownerEmail);
    expect(root.registered).toEqual([{ email: DEV.ownerEmail, password: kept.password, inviteCode: 'setup-code' }]);
    expect(root.signedIn).toEqual([kept]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(said).toEqual([`you are ${DEV.ownerEmail} on root; the password is in ${file}`]);
  });

  it('signs in as the owner it kept, signing up nobody', async () => {
    const root = rootSigningIn();
    const file = await ownerFile();
    await writeFile(file, JSON.stringify({ email: 'kept@koala.localhost', password: 'kept-password' }));
    expect(await devOwner({ rootApi: ROOT, file, say: () => undefined, send: root.send }, 'setup-code')).toBe('koala_sid=session-1');
    expect(root.registered).toEqual([]);
    expect(root.signedIn).toEqual([{ email: 'kept@koala.localhost', password: 'kept-password' }]);
  });

  it('stops with what root said when it refuses the sign-up, keeping no owner', async () => {
    const root = rootSigningIn({ status: 403, said: 'the setup code was used already' });
    const file = await ownerFile();
    await expect(devOwner({ rootApi: ROOT, file, say: () => undefined, send: root.send }, 'used-code')).rejects.toThrow('the dev owner could not sign up on root: 403 the setup code was used already');
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(root.signedIn).toEqual([]);
  });
});

describe('the chart revision dev-machine waits for', () => {
  it('reads --revision as a whole number from 1, or none when omitted, refusing anything else', () => {
    expect(revisionArgOf([])).toBeUndefined();
    expect(revisionArgOf(['--revision', '2'])).toBe(2);
    for (const bad of [['--revision'], ['--revision', '0'], ['--revision', 'two'], ['--revision', '1.5']]) {
      expect(() => revisionArgOf(bad), bad.join(' ')).toThrow('--revision is the chart revision to wait for');
    }
  });

  it('reports a failure with the dev prefix and exits with status 1', () => {
    const errors: string[] = [];
    const codes: number[] = [];
    reportDevFailure(new Error('root did not answer'), (line) => errors.push(line), (code) => codes.push(code));
    expect(errors).toEqual(['dev: root did not answer']);
    expect(codes).toEqual([1]);
  });
});

describe('whether dev finds this computer joined with Koala on it', () => {
  const done = { machineRoot: ROOT, service: true, k3s: true, koalaReady: true };

  it('is so once its machine file names this root, its agent runs as a service, its k3s is installed and its agent put Koala on it', () => {
    expect(devMachineReady(done, ROOT)).toBe(true);
  });

  it('is not so when the join stopped before k3s was installed, so the join runs again and asks for sudo', () => {
    expect(devMachineReady({ ...done, k3s: false }, ROOT)).toBe(false);
  });

  it('is not so when its service was never installed or it joined another root', () => {
    expect(devMachineReady({ ...done, service: false }, ROOT)).toBe(false);
    expect(devMachineReady({ ...done, machineRoot: 'http://another.root' }, ROOT)).toBe(false);
    expect(devMachineReady({ ...done, machineRoot: undefined }, ROOT)).toBe(false);
  });

  it('is not so when the join finished but Koala was never put on it, so dev waits for the install instead of applying a chart with no values', () => {
    expect(devMachineReady({ ...done, koalaReady: false }, ROOT)).toBe(false);
  });
});

describe('what dev reads on this computer to tell whether it joined', () => {
  async function aComputer(): Promise<{ places: JoinPlaces; joined: (left: { root?: string; service?: boolean; k3s?: boolean; held?: string }) => Promise<boolean> }> {
    const folder = await mkdtemp(join(tmpdir(), 'koala-dev-joined-'));
    const places: JoinPlaces = { machineFile: join(folder, 'machine.json'), service: join(folder, 'koala-machine.service'), kubeconfig: join(folder, 'k3s.yaml'), koalaHere: join(folder, 'koala-here') };
    return {
      places,
      joined: async (left) => {
        if (left.root) await writeFile(places.machineFile, JSON.stringify({ rootUrl: left.root, deviceId: 'd1' }));
        if (left.service) await writeFile(places.service, '[Unit]\n');
        if (left.k3s) await writeFile(places.kubeconfig, 'apiVersion: v1\n');
        if (left.held) await writeFile(places.koalaHere, left.held);
        return joinedAt(places)(ROOT);
      },
    };
  }
  const ready = koalaHereText({ instanceId: 'inst-1', installId: 'install-1', readyAt: '2026-12-18T10:00:00.000Z' });

  it('finds it joined once its machine file names this root, its service and k3s are installed and its agent says the Koala it put on is ready', async () => {
    expect(await (await aComputer()).joined({ root: ROOT, service: true, k3s: true, held: ready })).toBe(true);
  });

  it('finds it not joined while its agent is still putting Koala on it', async () => {
    expect(await (await aComputer()).joined({ root: ROOT, service: true, k3s: true, held: koalaHereText({ instanceId: 'inst-1', installId: 'install-1' }) })).toBe(false);
  });

  it('finds it not joined when the join stopped before k3s or the service were installed', async () => {
    expect(await (await aComputer()).joined({ root: ROOT, service: true, held: ready })).toBe(false);
    expect(await (await aComputer()).joined({ root: ROOT, k3s: true, held: ready })).toBe(false);
  });

  it('finds a computer that never joined, or joined another root, not joined', async () => {
    expect(await (await aComputer()).joined({})).toBe(false);
    expect(await (await aComputer()).joined({ root: 'http://another.root', service: true, k3s: true, held: ready })).toBe(false);
  });
});
