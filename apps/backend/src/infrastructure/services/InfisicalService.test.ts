import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { afterAll, describe, it, expect, vi, beforeEach } from 'vitest';

const post = vi.fn();
const get = vi.fn();
const patch = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({
  default: {
    post: (...a: unknown[]): unknown => post(...a),
    get: (...a: unknown[]): unknown => get(...a),
    patch: (...a: unknown[]): unknown => patch(...a),
    delete: (...a: unknown[]): unknown => del(...a),
  },
}));

import path from 'path';
import { InfisicalService } from './InfisicalService.js';
import { DependencyDownError, DependencyStates } from '../../platform/index.js';
import { objectWith } from '../../platform/lib/test-matchers.js';
import { testDataDir } from '../../platform/testing/data-dir.js';

const dataDir = testDataDir();

const files = {
  set: (file: string, data: string) => { writeFileSync(file, data); },
  get: (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined),
  has: (file: string): boolean => existsSync(file),
  clear: () => {
    if (existsSync(dataDir)) chmodSync(dataDir, 0o700);
    rmSync(dataDir, { recursive: true, force: true });
    mkdirSync(dataDir, { recursive: true });
  },
};
const unwritable = {
  add: (file: string) => { if (path.dirname(file) === dataDir) chmodSync(dataDir, 0o500); },
  clear: () => { if (existsSync(dataDir)) chmodSync(dataDir, 0o700); },
};

afterAll(() => {
  unwritable.clear();
  rmSync(dataDir, { recursive: true, force: true });
});

const MASTER_KEY = 'test-jwt-secret-key-that-is-at-least-32-chars-long';
const IDENTITY_FILE = path.join(dataDir, '.infisical-machine-identity');
const SHARED_AUTH_SECRET_FILE = path.join(dataDir, '.infisical-auth-secret');
const unreachable = () => Promise.reject(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }));
const status = (code: number) => Promise.reject(Object.assign(new Error(`status ${code}`), { response: { status: code } }));

const workspaceFound = () => get.mockResolvedValueOnce({ data: { workspaces: [{ id: 'ws1', name: 'provisioning-p1' }] } });

const bootstrapsAnew = (login: (body: { clientId?: string }) => unknown) => post.mockImplementation(async (url: string, body: { clientId?: string }) => {
  if (url.endsWith('/universal-auth/login')) return login(body);
  if (url.endsWith('/admin/bootstrap')) return { data: { identity: { id: 'id2', credentials: { token: 'boot' } }, organization: { id: 'org2' } } };
  if (url.endsWith('/client-secrets')) return { data: { clientSecret: 'cs2' } };
  return { data: { identityUniversalAuth: { clientId: 'cid2' } } };
});

describe('InfisicalService', () => {
  let service: InfisicalService;

  beforeEach(() => {
    files.clear();
    unwritable.clear();
    files.set(IDENTITY_FILE, JSON.stringify({ clientId: 'cid', clientSecret: 'cs', orgId: 'org' }));
    for (const fn of [post, get, patch, del]) fn.mockReset();
    service = new InfisicalService(MASTER_KEY, { url: 'http://vault:8080', production: false }, dataDir);
  });

  it('tells Needs attention how Infisical answered: a 503 as down with why, any other answer as up again, and a lost connection as down', async () => {
    const states = new DependencyStates({ process: 'backend', described: ['infisical'], log: () => undefined });
    const watched = new InfisicalService(MASTER_KEY, { url: 'http://vault:8080', production: false }, dataDir, states);
    post.mockImplementationOnce(() => status(503));
    await expect(watched.setSecret('p1', 'K', 'v')).rejects.toThrow(/^Infisical answered 503 to POST/);
    expect(states.down()).toEqual([objectWith({ dependency: 'infisical', name: 'Infisical', reason: 'it answered 503' })]);
    post.mockImplementationOnce(() => status(404));
    await expect(watched.setSecret('p1', 'K', 'v')).rejects.toThrow(/^Infisical answered 404 to POST/);
    expect(states.down()).toEqual([]);
    post.mockImplementationOnce(unreachable);
    await expect(watched.setSecret('p1', 'K', 'v')).rejects.toBeInstanceOf(DependencyDownError);
    expect(states.stateOf('infisical')).toMatchObject({ state: 'down' });
    states.stop();
  });

  it('reaches Infisical only at the address it was given', async () => {
    expect(await service.resolveBaseUrl()).toBe('http://vault:8080');
    post.mockResolvedValueOnce({ data: { accessToken: 'tok' } });
    workspaceFound();
    post.mockResolvedValueOnce({ data: {} });
    await service.setSecret('p1', 'STRIPE_KEY', 'sk_live_sentinel');
    expect(post.mock.calls.map((call) => String(call[0]))).toEqual([expect.stringMatching(/^http:\/\/vault:8080\//), expect.stringMatching(/^http:\/\/vault:8080\//)]);
  });

  it('refuses every call with the reason it was given where it reaches no Infisical, asking nothing', async () => {
    const none = new InfisicalService(MASTER_KEY, { none: 'root keeps no project\'s secrets, so it reaches no Infisical' }, dataDir);
    await expect(none.resolveBaseUrl()).rejects.toThrow('root keeps no project\'s secrets, so it reaches no Infisical');
    await expect(none.setSecret('p1', 'STRIPE_KEY', 'v')).rejects.toThrow('root keeps no project\'s secrets, so it reaches no Infisical');
    expect(post).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('fails a write the vault never received, and keeps no copy of the value anywhere', async () => {
    post.mockImplementation(unreachable);
    await expect(service.setSecret('p1', 'STRIPE_KEY', 'sk_live_sentinel')).rejects.toThrow();

    get.mockImplementation(unreachable);
    await expect(service.getSecret('p1', 'STRIPE_KEY')).rejects.toThrow();
  });

  it('writes to the vault and answers with a reference, never the value', async () => {
    post.mockResolvedValueOnce({ data: { accessToken: 'tok' } });
    workspaceFound();
    post.mockResolvedValueOnce({ data: {} });

    const saved = await service.setSecret('p1', 'STRIPE_KEY', 'sk_live_sentinel');

    expect(saved).toEqual({ secretReference: 'secret://p1/STRIPE_KEY' });
    expect(post.mock.calls[1]?.[1]).toMatchObject({ workspaceId: 'ws1', secretValue: 'sk_live_sentinel', environment: 'dev' });
  });

  it('reads a missing key as null, and any other failure as an error', async () => {
    post.mockResolvedValueOnce({ data: { accessToken: 'tok' } });
    workspaceFound();
    get.mockImplementationOnce(() => status(404));
    expect(await service.getSecret('p1', 'NOPE')).toBeNull();

    get.mockImplementationOnce(() => status(500));
    await expect(service.getSecret('p1', 'NOPE')).rejects.toThrow();
  });

  it('logs in again once when the access token has expired', async () => {
    post.mockResolvedValueOnce({ data: { accessToken: 'old' } });
    workspaceFound();
    get.mockImplementationOnce(() => status(401));
    post.mockResolvedValueOnce({ data: { accessToken: 'new' } });
    get.mockResolvedValueOnce({ data: { secret: { secretValue: 'v' } } });

    expect(await service.hasSecret('p1', 'KEY')).toBe(true);
    expect(get.mock.calls[2]?.[1]).toMatchObject({ headers: { Authorization: 'Bearer new' } });
  });

  it('lists keys and references without any part of a value', async () => {
    post.mockResolvedValueOnce({ data: { accessToken: 'tok' } });
    workspaceFound();
    get.mockResolvedValueOnce({ data: { secrets: [{ secretKey: 'STRIPE_KEY', secretValue: 'sk_live_sentinel', version: 2 }] } });

    const list = await service.listSecrets('p1');

    expect(list).toEqual([{ key: 'STRIPE_KEY', secretReference: 'secret://p1/STRIPE_KEY', version: 2 }]);
    expect(JSON.stringify(list)).not.toContain('sk_live');
  });

  it('deletes with the workspace in the body, the only place Infisical reads it', async () => {
    post.mockResolvedValueOnce({ data: { accessToken: 'tok' } });
    workspaceFound();
    del.mockResolvedValueOnce({ data: {} });

    await service.deleteSecret('p1', 'KEY');

    expect(del.mock.calls[0]?.[1]).toMatchObject({ data: { workspaceId: 'ws1', environment: 'dev' } });
  });

  it('makes a new machine identity when Infisical refuses the stored one and is new, as after it was wiped, and keeps it whole and readable by its owner alone over one that was readable by everyone', async () => {
    chmodSync(IDENTITY_FILE, 0o644);
    bootstrapsAnew((body) => (body.clientId === 'cid2' ? { data: { accessToken: 'fresh' } } : status(401)));

    expect(await service.authenticate()).toBe('fresh');
    expect(JSON.parse(files.get(IDENTITY_FILE)!)).toEqual({ clientId: 'cid2', clientSecret: 'cs2', orgId: 'org2' });
    expect(statSync(IDENTITY_FILE).mode & 0o777).toBe(0o600);
  });

  it('keeps its identity apart from the auth secret Infisical signs with, which the setup script writes', async () => {
    files.clear();
    files.set(SHARED_AUTH_SECRET_FILE, 'the signing secret the setup script wrote');
    bootstrapsAnew(() => ({ data: { accessToken: 'fresh' } }));

    expect(await service.authenticate()).toBe('fresh');
    expect(JSON.parse(files.get(IDENTITY_FILE)!)).toEqual({ clientId: 'cid2', clientSecret: 'cs2', orgId: 'org2' });
    expect(files.get(SHARED_AUTH_SECRET_FILE)).toBe('the signing secret the setup script wrote');
  });

  it('fails, naming the file, when the identity it made cannot be kept', async () => {
    files.clear();
    unwritable.add(IDENTITY_FILE);
    bootstrapsAnew(() => ({ data: { accessToken: 'fresh' } }));

    await expect(service.authenticate()).rejects.toThrow(`could not keep Infisical's machine identity at ${IDENTITY_FILE}: EACCES: permission denied`);
    expect(files.has(IDENTITY_FILE)).toBe(false);
  });

  it('says so when Infisical refuses the stored identity and is not new, keeping the file as it was', async () => {
    post.mockImplementation(async (url: string) => (url.endsWith('/admin/bootstrap') ? status(400) : status(401)));

    await expect(service.authenticate()).rejects.toThrow('refuses the machine identity');
    expect(JSON.parse(files.get(IDENTITY_FILE)!)).toEqual({ clientId: 'cid', clientSecret: 'cs', orgId: 'org' });
  });

  it('tells a reader Infisical refuses from one it cannot be asked about', async () => {
    post.mockImplementationOnce(() => status(401));
    expect(await service.readerWorks({ clientId: 'gone', clientSecret: 'x' })).toBe(false);
    post.mockResolvedValueOnce({ data: { accessToken: 'tok' } });
    expect(await service.readerWorks({ clientId: 'r', clientSecret: 'x' })).toBe(true);
    post.mockImplementationOnce(unreachable);
    await expect(service.readerWorks({ clientId: 'r', clientSecret: 'x' })).rejects.toThrow('ECONNREFUSED');
  });

  it('finds the workspace again when the one it knew is gone, rather than reading a gone workspace as an empty one', async () => {
    const gone = () => Promise.reject(Object.assign(new Error('status 404'), { response: { status: 404, data: { message: "Project with ID 'ws1' not found during bot lookup." } } }));
    const missing = () => Promise.reject(Object.assign(new Error('status 404'), { response: { status: 404, data: { message: "Secret with name 'KEY' not found" } } }));
    post.mockImplementation(async (url: string, body: { workspaceId?: string; projectName?: string }) => {
      if (url.endsWith('/universal-auth/login')) return { data: { accessToken: 'tok' } };
      if (url.endsWith('/api/v2/workspace')) return { data: { project: { id: 'ws2' } } };
      return body.workspaceId === 'ws2' ? { data: {} } : gone();
    });
    get.mockImplementation(async (url: string, options: { params?: { workspaceId?: string } }) => {
      if (url.endsWith('/api/v1/workspace')) return { data: { workspaces: [] } };
      if (url.endsWith('/api/v1/workspace/ws2')) return { data: { workspace: { id: 'ws2' } } };
      return options.params?.workspaceId === 'ws2' ? missing() : gone();
    });
    get.mockResolvedValueOnce({ data: { workspaces: [{ id: 'ws1', name: 'provisioning-p1' }] } });

    expect(await service.getSecret('p1', 'KEY')).toBeNull();
    expect(await service.workspaceIdFor('p1')).toBe('ws2');
    await service.setSecret('p1', 'KEY', 'v');
    expect(post.mock.calls.filter(([url]) => String(url).includes('/secrets/raw/')).map(([, body]) => (body as { workspaceId: string }).workspaceId)).toEqual(['ws2']);
  });

  it('hands the operator and a new reader the workspace as it is now, not the id it knew before Infisical lost it', async () => {
    const gone = () => Promise.reject(Object.assign(new Error('status 404'), { response: { status: 404, data: { message: 'Project with ws1 not found' } } }));
    let listed = [{ id: 'ws1', name: 'provisioning-p1' }];
    post.mockImplementation(async (url: string) => {
      if (url.endsWith('/universal-auth/login')) return { data: { accessToken: 'tok' } };
      if (url.endsWith('/api/v2/workspace')) return { data: { project: { id: 'ws2' } } };
      if (url.endsWith('/api/v1/identities')) return { data: { identity: { id: 'id1' } } };
      if (url.endsWith('/universal-auth/identities/id1')) return { data: { identityUniversalAuth: { clientId: 'reader' } } };
      if (url.endsWith('/client-secrets')) return { data: { clientSecret: 'reader-secret' } };
      if (url.includes('/identity-memberships/')) return url.includes('/workspace/ws2/') ? { data: {} } : gone();
      return { data: {} };
    });
    get.mockImplementation(async (url: string) => {
      if (url.endsWith('/api/v1/workspace')) return { data: { workspaces: listed } };
      if (url.endsWith('/api/v1/workspace/ws1')) return listed.length > 0 ? { data: { workspace: { id: 'ws1' } } } : gone();
      return { data: { workspace: { id: 'ws2' } } };
    });

    expect(await service.workspaceIdFor('p1')).toBe('ws1');
    listed = [];
    expect(await service.workspaceIdFor('p1')).toBe('ws2');

    const fresh = new InfisicalService(MASTER_KEY, { url: 'http://vault:8080', production: false }, dataDir);
    listed = [{ id: 'ws1', name: 'provisioning-p1' }];
    expect(await fresh.workspaceIdFor('p1')).toBe('ws1');
    listed = [];
    expect(await fresh.createProjectReader('p1')).toEqual({ clientId: 'reader', clientSecret: 'reader-secret' });
    expect(post.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/identity-memberships/')).at(-1)).toContain('/workspace/ws2/');
  });

  it('removes a project\'s readers and its workspace, and only that project\'s, addressing each by an id whatever it carries', async () => {
    files.set(IDENTITY_FILE, JSON.stringify({ clientId: 'cid', clientSecret: 'cs', orgId: 'org/1 #' }));
    post.mockResolvedValue({ data: { accessToken: 'tok' } });
    get.mockImplementation(async (url: string) => {
      if (url.includes('/identity-memberships')) return { data: { identityMemberships: [
        { identity: { id: 'id/1?', name: 'reader-p1-0000abcd' } },
        { identity: { id: 'id2', name: 'reader-p10-0000abcd' } },
        { identity: { name: 'reader-p1-0000ffff' } },
      ] } };
      return { data: { workspaces: [{ id: 'ws/9', name: 'provisioning-p1' }, { id: 'ws10', name: 'provisioning-p10' }] } };
    });
    del.mockResolvedValue({ data: {} });

    expect(await service.removeProject('p1')).toEqual({ workspace: true, readers: 1 });

    expect(get.mock.calls.map(([url]) => String(url))).toEqual([
      'http://vault:8080/api/v2/organizations/org%2F1%20%23/identity-memberships',
      'http://vault:8080/api/v1/workspace',
    ]);
    expect(del.mock.calls.map(([url]) => String(url))).toEqual([
      'http://vault:8080/api/v1/identities/id%2F1%3F',
      'http://vault:8080/api/v1/workspace/ws%2F9',
    ]);
    expect(del.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: 'Bearer tok' } });
  });

  it('removes nothing more of a project Infisical holds no workspace for, and says so', async () => {
    post.mockResolvedValue({ data: { accessToken: 'tok' } });
    get.mockImplementation(async (url: string) => (url.includes('/identity-memberships')
      ? { data: { identityMemberships: [] } }
      : { data: { workspaces: [{ id: 'ws10', name: 'provisioning-p10' }] } }));

    expect(await service.removeProject('p1')).toEqual({ workspace: false, readers: 0 });
    expect(del).not.toHaveBeenCalled();
  });

  it('names the request Infisical refused and what it said, never only the status', async () => {
    post.mockResolvedValueOnce({ data: { accessToken: 'tok' } });
    workspaceFound();
    get.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('Request failed with status code 403'), { response: { status: 403, data: { message: 'You are not allowed to read secrets' } } })));
    await expect(service.getSecret('p1', 'KEY')).rejects.toThrow('Infisical answered 403 to GET /api/v3/secrets/raw/KEY: You are not allowed to read secrets');
  });

  it('refuses to authenticate with no machine identity instead of inventing a token', async () => {
    files.clear();
    post.mockImplementation(unreachable);
    await expect(service.authenticate()).rejects.toThrow();
  });
});
