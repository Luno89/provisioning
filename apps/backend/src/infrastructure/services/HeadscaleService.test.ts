import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { HeadscaleService } from './HeadscaleService.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { decryptValue, encryptValue } from '../../platform/index.js';

const BASE = 'http://headscale.test';
const server = interceptHttp();
const service = () => new HeadscaleService('master-key', { headscaleUrl: BASE, headscaleApiKey: '  api-key  ' }, testDataDir());
const authorized = (request: Request): boolean => request.headers.get('authorization') === 'Bearer api-key';

const knowsUser = (name: string, id = '7') => http.get(`${BASE}/api/v1/user`, ({ request }) => (authorized(request) && new URL(request.url).searchParams.get('name') === name ? HttpResponse.json({ users: [{ id, name }] }) : HttpResponse.json({ users: [] })));

describe('HeadscaleService', () => {
  it('makes an api key with headscale in its container when it was given none, and signs with it', async () => {
    const docker = recordingProcesses(() => ({ stdout: 'made-key\n' }));
    server.use(
      http.get(`${BASE}/api/v1/user`, ({ request }) => (request.headers.get('authorization') === 'Bearer made-key' ? HttpResponse.json({ users: [{ id: '7', name: 'platform-u1' }] }) : new HttpResponse(null, { status: 401 }))),
      http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [] })),
    );
    const headscale = new HeadscaleService('master-key', { headscaleUrl: BASE }, testDataDir(), docker);
    expect(await headscale.listUserDevices('u1')).toEqual([]);
    expect(docker.ran.map((run) => [run.command, ...run.args])).toEqual([['docker', 'exec', 'provisioning-headscale', 'headscale', 'apikeys', 'create', '--expiration', '87600h']]);
  });

  it('keeps the api key it made whole and readable by its owner alone, even over a refused one that was readable by everyone', async () => {
    const dataDir = testDataDir();
    mkdirSync(dataDir, { recursive: true });
    const keyFile = path.join(dataDir, '.headscale-api-key');
    writeFileSync(keyFile, encryptValue('refused-key', 'master-key'), { mode: 0o644 });
    try {
      const docker = recordingProcesses(() => ({ stdout: 'made-key\n' }));
      server.use(
        http.get(`${BASE}/api/v1/apikey`, () => new HttpResponse(null, { status: 401 })),
        http.get(`${BASE}/api/v1/user`, ({ request }) => (request.headers.get('authorization') === 'Bearer made-key' ? HttpResponse.json({ users: [{ id: '7', name: 'platform-u1' }] }) : new HttpResponse(null, { status: 401 }))),
        http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [] })),
      );
      await new HeadscaleService('master-key', { headscaleUrl: BASE }, dataDir, docker).listUserDevices('u1');
      expect(statSync(keyFile).mode & 0o777).toBe(0o600);
      expect(decryptValue(readFileSync(keyFile, 'utf8'), 'master-key')).toBe('made-key');
      expect(readdirSync(dataDir)).toEqual(['.headscale-api-key']);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('says why headscale could not make an api key', async () => {
    const docker = recordingProcesses(() => ({ code: 1, stderr: 'No such container: provisioning-headscale\n' }));
    const headscale = new HeadscaleService('master-key', { headscaleUrl: BASE }, testDataDir(), docker);
    await expect(headscale.listUserDevices('u1')).rejects.toThrow('No such container: provisioning-headscale');
  });

  it('signs every call with the api key it was given, trimmed', async () => {
    server.use(knowsUser('platform-u1'), http.get(`${BASE}/api/v1/node`, ({ request }) => (authorized(request) ? HttpResponse.json({ nodes: [] }) : new HttpResponse(null, { status: 401 }))));
    expect(await service().listUserDevices('u1')).toEqual([]);
  });

  it('makes the person\'s mesh user the first time and remembers it', async () => {
    let created = 0;
    server.use(
      http.get(`${BASE}/api/v1/user`, () => HttpResponse.json({ users: [] })),
      http.post(`${BASE}/api/v1/user`, async ({ request }) => { created += 1; expect(await request.json()).toEqual({ name: 'platform-u1' }); return HttpResponse.json({ user: { id: '9' } }); }),
      http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [] })),
    );
    const headscale = service();
    await headscale.listUserDevices('u1');
    await headscale.listUserDevices('u1');
    expect(created).toBe(1);
  });

  it('says why the user could not be listed or made', async () => {
    server.use(http.get(`${BASE}/api/v1/user`, () => new HttpResponse(null, { status: 500 })));
    await expect(service().listUserDevices('u1')).rejects.toThrow('Failed to list Headscale users: HTTP 500');
    server.use(http.get(`${BASE}/api/v1/user`, () => HttpResponse.json({ users: [] })), http.post(`${BASE}/api/v1/user`, () => new HttpResponse('nope', { status: 400 })));
    await expect(service().listUserDevices('u2')).rejects.toThrow('Failed to create Headscale user "platform-u2": HTTP 400 nope');
  });

  it('lists a person\'s machines with their addresses and whether they are online', async () => {
    server.use(knowsUser('platform-u1'), http.get(`${BASE}/api/v1/node`, ({ request }) => (new URL(request.url).searchParams.get('user') === 'platform-u1'
      ? HttpResponse.json({ nodes: [{ id: '1', name: 'laptop', ipAddresses: ['100.64.0.2'], online: true, lastSeen: 'then' }, { id: '2', name: 'box' }] })
      : HttpResponse.json({ nodes: [] }))));
    expect(await service().listUserDevices('u1')).toEqual([
      { id: '1', name: 'laptop', ipAddresses: ['100.64.0.2'], online: true, lastSeen: 'then' },
      { id: '2', name: 'box', ipAddresses: [], online: false },
    ]);
  });

  it('lists the addresses the mesh gives a person\'s machines in one call, making no mesh user, and says the status it was refused with', async () => {
    const asked: string[] = [];
    server.use(
      http.get(`${BASE}/api/v1/user`, () => { asked.push('user'); return HttpResponse.json({ users: [] }); }),
      http.get(`${BASE}/api/v1/node`, ({ request }) => { asked.push(`node ${new URL(request.url).searchParams.get('user')}`); return HttpResponse.json({ nodes: [{ id: '1', ipAddresses: ['100.64.0.2', 'fd7a::2'] }, { id: '2' }] }); }),
    );
    expect(await service().meshAddresses('u1')).toEqual(['100.64.0.2', 'fd7a::2']);
    expect(asked).toEqual(['node platform-u1']);
    server.use(http.get(`${BASE}/api/v1/node`, () => new HttpResponse(null, { status: 503 })));
    await expect(service().meshAddresses('u1')).rejects.toMatchObject({ message: 'Failed to list Headscale nodes: HTTP 503', status: 503 });
  });

  it('makes a pre-auth key for the person\'s mesh user, reusable and expiring as asked', async () => {
    server.use(knowsUser('platform-u1', '7'), http.post(`${BASE}/api/v1/preauthkey`, async ({ request }) => {
      const body = await request.json() as { user: string; reusable: boolean; ephemeral: boolean; expiration: string };
      expect(body).toMatchObject({ user: '7', reusable: true, ephemeral: false });
      expect(Date.parse(body.expiration) - Date.now()).toBeGreaterThan(590_000);
      return HttpResponse.json({ preAuthKey: { key: 'tskey-1', expiration: body.expiration } });
    }));
    expect(await service().createPreAuthKey('u1', { reusable: true, expirySeconds: 600 })).toMatchObject({ key: 'tskey-1' });
  });

  it('makes a single-use key lasting an hour when nothing is asked, and says why one could not be made', async () => {
    server.use(knowsUser('platform-u1'), http.post(`${BASE}/api/v1/preauthkey`, async ({ request }) => {
      const body = await request.json() as { reusable: boolean; expiration: string };
      expect(body.reusable).toBe(false);
      expect(Date.parse(body.expiration) - Date.now()).toBeGreaterThan(3_590_000);
      return HttpResponse.json({ preAuthKey: { key: 'tskey-2', expiration: body.expiration } });
    }));
    expect((await service().createPreAuthKey('u1')).key).toBe('tskey-2');
    server.use(http.post(`${BASE}/api/v1/preauthkey`, () => new HttpResponse('denied', { status: 403 })));
    await expect(service().createPreAuthKey('u1')).rejects.toThrow('Failed to create Headscale pre-auth key: HTTP 403 denied');
  });

  it('takes a machine off the mesh by its address, and leaves the others', async () => {
    const removed: string[] = [];
    server.use(knowsUser('platform-u1'), http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [{ id: '1', name: 'a', ipAddresses: ['100.64.0.2'] }, { id: '2', name: 'b', ipAddresses: ['100.64.0.3'] }] })), http.delete(`${BASE}/api/v1/node/:id`, ({ params }) => { removed.push(String(params.id)); return HttpResponse.json({}); }));
    await service().removeNode('u1', '100.64.0.3');
    await service().removeNode('u1', '100.64.9.9');
    expect(removed).toEqual(['2']);
  });

  it('removes a person\'s mesh user with all their machines, and does nothing for one it never made', async () => {
    const removed: string[] = [];
    server.use(
      knowsUser('platform-u1', '7'),
      http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [{ id: '1' }, { id: '2' }] })),
      http.delete(`${BASE}/api/v1/node/:id`, ({ params }) => { removed.push(`node ${String(params.id)}`); return HttpResponse.json({}); }),
      http.delete(`${BASE}/api/v1/user/:id`, ({ params }) => { removed.push(`user ${String(params.id)}`); return HttpResponse.json({}); }),
    );
    expect(await service().removeUser('u1')).toEqual({ devices: 2, user: true });
    expect(removed).toEqual(['node 1', 'node 2', 'user 7']);
    expect(await service().removeUser('nobody')).toEqual({ devices: 0, user: false });
  });

  it('treats a mesh user already gone as removed but fails on any other refusal', async () => {
    server.use(knowsUser('platform-u1'), http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [] })), http.delete(`${BASE}/api/v1/user/:id`, () => new HttpResponse(null, { status: 404 })));
    expect(await service().removeUser('u1')).toEqual({ devices: 0, user: true });
    server.use(http.delete(`${BASE}/api/v1/user/:id`, () => new HttpResponse('busy', { status: 500 })));
    await expect(service().removeUser('u1')).rejects.toThrow('Failed to delete Headscale user "platform-u1": HTTP 500 busy');
  });

  it('treats a machine its own uninstall already took off the mesh as removed, while removing the person or the machine, but fails on any other refusal', async () => {
    const removed: string[] = [];
    server.use(
      knowsUser('platform-u1', '7'),
      http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [{ id: '5', ipAddresses: ['100.64.0.5'] }, { id: '6', ipAddresses: ['100.64.0.6'] }] })),
      http.delete(`${BASE}/api/v1/node/:id`, ({ params }) => { if (params.id === '5') return HttpResponse.json({ code: 5, message: 'node not found' }, { status: 404 }); removed.push(`node ${String(params.id)}`); return HttpResponse.json({}); }),
      http.delete(`${BASE}/api/v1/user/:id`, ({ params }) => { removed.push(`user ${String(params.id)}`); return HttpResponse.json({}); }),
    );
    expect(await service().removeUser('u1')).toEqual({ devices: 2, user: true });
    expect(removed).toEqual(['node 6', 'user 7']);
    await service().removeNode('u1', '100.64.0.5');
    server.use(http.delete(`${BASE}/api/v1/node/:id`, () => new HttpResponse('busy', { status: 500 })));
    await expect(service().removeUser('u1')).rejects.toThrow('Failed to revoke Headscale node 5: HTTP 500 busy');
    await expect(service().removeNode('u1', '100.64.0.6')).rejects.toThrow('Failed to revoke Headscale node 6: HTTP 500 busy');
  });

  it('lists the addresses of every machine carrying a tag', async () => {
    server.use(http.get(`${BASE}/api/v1/node`, () => HttpResponse.json({ nodes: [{ ipAddresses: ['100.64.0.1', 'fd7a::1'], tags: ['tag:platform'] }, { ipAddresses: ['100.64.0.2'], tags: ['tag:pool'] }, { tags: ['tag:platform'] }] })));
    expect(await service().taggedAddresses('tag:platform')).toEqual(['100.64.0.1', 'fd7a::1']);
    server.use(http.get(`${BASE}/api/v1/node`, () => new HttpResponse(null, { status: 500 })));
    await expect(service().taggedAddresses('tag:platform')).rejects.toThrow('Failed to list Headscale nodes: HTTP 500');
  });

  it('finds the mesh address of a machine', async () => {
    server.use(http.get(`${BASE}/api/v1/node/:id`, ({ params }) => (params.id === '1' ? HttpResponse.json({ node: { ipAddresses: ['fd7a::1', '100.64.0.9'] } }) : new HttpResponse(null, { status: 404 }))));
    expect(await service().resolveDeviceMeshIp('1')).toBe('100.64.0.9');
    await expect(service().resolveDeviceMeshIp('2')).rejects.toThrow('Failed to get Headscale node 2: HTTP 404');
  });
});
