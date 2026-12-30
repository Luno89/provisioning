import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Processes } from '@koala/engine-core/processes';
import { decryptValue, encryptValue } from '../../platform/lib/crypto.js';
import { DependencyDownError } from '../../platform/lib/dependencies.js';
import { DependencyStates } from '../../platform/services/DependencyStates.js';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { GiteaService } from './GiteaService.js';
import { documentsThroughAnAccountBehaviour, unexpectedRefusals } from '../testing/project-repo-behaviour.js';
import { ProjectRepoService } from './ProjectRepoService.js';

const KEY = 'a'.repeat(64) as never;
const webhook = async (id: string) => `http://10.0.0.5:3001/webhooks/gitea/${id}`;

function setUp(options: { webhook?: typeof webhook | undefined; defaultCluster?: string | undefined } = {}) {
  const db = memoryDatabase();
  const gitea = mock<GiteaService>();
  gitea.createUserAccount.mockImplementation(async (_username, _email, password) => ({ password: password! }));
  gitea.revokeUserToken.mockResolvedValue(undefined);
  const make = (withDb = db, withGitea: GiteaService = gitea) => new ProjectRepoService(withDb, withGitea, KEY, 'webhook' in options ? options.webhook : webhook, { refusals: unexpectedRefusals, ...(options.defaultCluster ? { defaultCluster: options.defaultCluster } : {}) });
  return { db, gitea, repos: make(), make };
}

describe('the Gitea user behind an account', () => {
  const kept = async (db: ReturnType<typeof memoryDatabase>, ownerId: string) => decryptValue((await db.projects.getGiteaAccount(ownerId))!.passwordEnc, KEY);

  it('is made in Gitea with the password Koala keeps, sealed, and that password is the one handed back', async () => {
    const { db, gitea, repos } = setUp();
    gitea.passwordWorks.mockResolvedValue(false);
    gitea.userExists.mockResolvedValue(false);
    expect(await repos.ensureAccountFor('space-1')).toEqual({ username: 'koala-space1' });
    const password = await kept(db, 'space-1');
    expect(gitea.createUserAccount).toHaveBeenCalledWith('koala-space1', 'koala-space1@koala.local', password);
    expect((await db.projects.getGiteaAccount('space-1'))?.passwordEnc).not.toContain(password);
  });

  it('asks Gitea nothing more once Gitea confirms it holds the kept password', async () => {
    const { db, gitea, repos } = setUp();
    gitea.passwordWorks.mockResolvedValue(true);
    await repos.ensureAccountFor('space-2');
    expect(gitea.passwordWorks).toHaveBeenCalledWith('koala-space2', await kept(db, 'space-2'));
    expect(gitea.createUserAccount).not.toHaveBeenCalled();
    expect(gitea.setUserPassword).not.toHaveBeenCalled();
  });

  it('sets Gitea\'s password to the kept one again whenever it cannot confirm Gitea holds it', async () => {
    const { db, gitea, repos } = setUp();
    gitea.passwordWorks.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    gitea.userExists.mockResolvedValue(true);
    await repos.ensureAccountFor('space-3');
    expect(gitea.setUserPassword).not.toHaveBeenCalled();
    await repos.ensureAccountFor('space-3');
    expect(gitea.setUserPassword).toHaveBeenCalledWith('koala-space3', await kept(db, 'space-3'));
  });

  it('ends with one kept password when two processes make the account at once, both setting Gitea to it', async () => {
    const { db, gitea, repos, make } = setUp();
    gitea.passwordWorks.mockResolvedValue(false);
    gitea.userExists.mockResolvedValue(false);
    const inGitea: string[] = [];
    let made = false;
    gitea.createUserAccount.mockImplementation(async (_username, _email, password) => {
      if (made) throw new Error('Failed to create Gitea account koala-space4: HTTP 422 {"message":"user already exists [name: koala-space4]"}');
      made = true;
      inGitea.push(password!);
      return { password: password! };
    });
    gitea.userExists.mockImplementation(async () => made);
    gitea.setUserPassword.mockImplementation(async (_username, password) => { inGitea.push(password); });
    const [ours, theirs] = await Promise.all([repos.ensureAccountFor('space-4'), make().ensureAccountFor('space-4')]);
    expect([ours.username, theirs.username]).toEqual(['koala-space4', 'koala-space4']);
    expect(new Set(inGitea)).toEqual(new Set([await kept(db, 'space-4')]));
  });

  it('is asked of Gitea once when several runs of one process need it at the same moment', async () => {
    const { gitea, repos } = setUp();
    gitea.passwordWorks.mockImplementation(async () => { await new Promise((done) => setImmediate(done)); return true; });
    await Promise.all([repos.ensureAccountFor('space-5'), repos.ensureAccountFor('space-5'), repos.ensureAccountFor('space-5')]);
    expect(gitea.passwordWorks).toHaveBeenCalledTimes(1);
  });

  it('passes on a refusal to make the user, keeping the password, so the next call makes it with that password', async () => {
    const { db, gitea, repos } = setUp();
    gitea.passwordWorks.mockResolvedValue(false);
    gitea.userExists.mockResolvedValue(false);
    gitea.createUserAccount.mockRejectedValueOnce(Object.assign(new Error('Failed to create Gitea account koala-space6: HTTP 403 forbidden'), { status: 403 }));
    await expect(repos.ensureAccountFor('space-6')).rejects.toThrow('HTTP 403');
    const password = await kept(db, 'space-6');
    await repos.ensureAccountFor('space-6');
    expect(gitea.createUserAccount).toHaveBeenLastCalledWith('koala-space6', 'koala-space6@koala.local', password);
  });
});

describe('the Gitea user behind an account, while Gitea is down', () => {
  const server = interceptHttp();
  const BASE = 'http://gitea.test';

  it('answers the person at once with Gitea\'s state, holding no backoff, and sets the kept password on the next call once Gitea answers', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'gitea-down-'));
    writeFileSync(path.join(dataDir, '.gitea-admin-password'), 'admin-pass');
    writeFileSync(path.join(dataDir, '.gitea-admin-token'), encryptValue('bot-token', KEY));
    writeFileSync(path.join(dataDir, '.gitea-admin-token.scopes'), JSON.stringify(['write:repository', 'write:package', 'write:admin', 'write:user', 'write:organization']));
    const states = new DependencyStates({ process: 'backend', described: ['gitea'], log: () => undefined });
    const gitea = new GiteaService(KEY, { url: BASE }, { processes: mock<Processes>(), dataDir, reportsTo: states });
    const db = memoryDatabase();
    const repos = new ProjectRepoService(db, gitea, KEY, webhook, { refusals: unexpectedRefusals, again: () => { throw new Error('a person\'s request was put on a backoff'); } });
    let up = false;
    let inGitea: string | undefined;
    server.use(
      http.get(`${BASE}/api/v1/user`, ({ request }) => {
        if (!up) return new HttpResponse('gitea is restarting', { status: 503 });
        const auth = request.headers.get('authorization') ?? '';
        if (auth.startsWith('token ')) return HttpResponse.json({});
        return auth === `Basic ${Buffer.from(`koala-space7:${inGitea}`).toString('base64')}` ? HttpResponse.json({ login: 'koala-space7' }) : new HttpResponse(null, { status: 401 });
      }),
      http.get(`${BASE}/api/v1/users/koala-space7`, () => HttpResponse.json({ login: 'koala-space7' })),
      http.patch(`${BASE}/api/v1/admin/users/koala-space7`, async ({ request }) => { inGitea = ((await request.json()) as { password: string }).password; return HttpResponse.json({}); }),
    );
    const down = await repos.ensureAccountFor('space-7').catch((err: unknown) => err);
    expect(down).toBeInstanceOf(DependencyDownError);
    expect(down).toMatchObject({ status: 503, dependency: 'gitea', reason: 'it answered 503' });
    up = true;
    expect(await repos.ensureAccountFor('space-7')).toEqual({ username: 'koala-space7' });
    expect(inGitea).toBe(decryptValue((await db.projects.getGiteaAccount('space-7'))!.passwordEnc, KEY));
    states.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
});

describe('a project with no repository', () => {
  it('is registered as a local project with a name, a language and where it runs', async () => {
    const { db, repos } = setUp();
    const project = await repos.register('ann', '  Laptop  ', { language: 'node', executionTarget: { kind: 'local-device', deviceId: 'dev-1' } });
    expect(project).toMatchObject({ name: 'Laptop', ownerId: 'ann', language: 'node', appType: 'local', executionTarget: { kind: 'local-device', deviceId: 'dev-1' } });
    expect((await db.projects.getProjects()).map((entry) => entry.id)).toEqual([project.id]);
  });

  it('is named "project" when the name is blank, and carries no language or target nobody gave', async () => {
    const { repos } = setUp();
    const project = await repos.register('ann', '   ');
    expect(project.name).toBe('project');
    expect(project).not.toHaveProperty('language');
    expect(project).not.toHaveProperty('executionTarget');
  });

  it('takes the id it is given, so whoever asked can find it again', async () => {
    const { db, repos } = setUp();
    expect(await repos.register('ann', 'Survey', { id: 'project-t1' })).toMatchObject({ id: 'project-t1', name: 'Survey', appType: 'local' });
    expect((await db.projects.getProjects()).map((entry) => entry.id)).toEqual(['project-t1']);
  });

  it('is refused past the limit of projects a person may have', async () => {
    const { db, repos } = setUp();
    for (let index = 0; index < 50; index += 1) await db.projects.saveProject({ id: `p${index}`, name: `p${index}`, ownerId: 'ann', appType: 'local', roles: [], createdAt: 't' });
    await expect(repos.register('ann', 'one more')).rejects.toThrow('You already have 50 projects (limit 50).');
    await expect(repos.register('bo', 'fine')).resolves.toMatchObject({ ownerId: 'bo' });
  });

  it('is removed with its records, and unlinked from its trees, when its machine is removed', async () => {
    const { db, repos } = setUp();
    const target = { kind: 'local-device' as const, deviceId: 'dev-1' };
    await db.projects.saveProject({ id: 'local', name: 'L', ownerId: 'ann', appType: 'local', executionTarget: target, roles: [], createdAt: 't' });
    await db.projects.saveProject({ id: 'other-device', name: 'O', ownerId: 'ann', appType: 'local', executionTarget: { kind: 'local-device', deviceId: 'dev-2' }, roles: [], createdAt: 't' });
    await db.projects.saveProject({ id: 'theirs', name: 'T', ownerId: 'bo', appType: 'local', executionTarget: target, roles: [], createdAt: 't' });
    await db.projects.saveProject({ id: 'repo-backed', name: 'R', ownerId: 'ann', appType: 'gitapp', giteaOwner: 'o', giteaRepo: 'r', executionTarget: target, roles: [], createdAt: 't' });
    await db.projects.saveTree({ id: 't1', ownerId: 'ann', name: 'T', type: 'api-service', projectIds: ['local', 'other-device'], createdAt: 't', updatedAt: 't' });
    await repos.removeFor('ann', 'dev-1');
    expect((await db.projects.getProjects()).map((entry) => entry.id).sort()).toEqual(['other-device', 'repo-backed', 'theirs']);
    expect((await db.projects.getTrees())[0]?.projectIds).toEqual(['other-device']);
  });

  it('is named, with every other one kept only in a folder there, before its machine is removed', async () => {
    const { db, repos } = setUp();
    const target = { kind: 'local-device' as const, deviceId: 'dev-1' };
    await db.projects.saveProject({ id: 'first', name: 'laptop - koala', ownerId: 'ann', appType: 'local', executionTarget: target, roles: [], createdAt: 't' });
    await db.projects.saveProject({ id: 'second', name: 'Notes', ownerId: 'ann', appType: 'local', executionTarget: { ...target, path: 'notes' }, roles: [], createdAt: 't' });
    await db.projects.saveProject({ id: 'theirs', name: 'T', ownerId: 'bo', appType: 'local', executionTarget: target, roles: [], createdAt: 't' });
    await db.projects.saveProject({ id: 'repo-backed', name: 'R', ownerId: 'ann', appType: 'gitapp', giteaOwner: 'o', giteaRepo: 'r', executionTarget: target, roles: [], createdAt: 't' });
    const going = (await repos.keptOnlyOn('ann', 'dev-1')).map((project) => project.name);
    expect(going).toEqual(['laptop - koala', 'Notes']);
    await repos.removeFor('ann', 'dev-1');
    expect((await db.projects.getProjects()).map((project) => project.name).filter((name) => going.includes(name))).toEqual([]);
  });

  it('is nothing to remove when the machine made none', async () => {
    const { db, repos } = setUp();
    await db.projects.saveProject({ id: 'kept', name: 'K', ownerId: 'ann', appType: 'local', roles: [], createdAt: 't' });
    await repos.removeFor('ann', 'dev-1');
    expect(await db.projects.getProjects()).toHaveLength(1);
  });
});

describe('pointing every project\'s build webhook at where Gitea reaches Koala now', () => {
  it('moves each project with a repository and a webhook onto the current address, with its own secret, and leaves the rest alone', async () => {
    const { db, gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue(null);
    const made = await repos.createProject('u1', { id: 'p1', name: 'Shop', repo: 'shop', autoDeployOnBuild: true });
    await db.projects.saveProject({ id: 'local', name: 'L', ownerId: 'u1', appType: 'local', roles: [], createdAt: 't' });
    await db.projects.saveProjectInfo({ ...made, id: 'going', giteaRepo: 'going' });
    await db.projects.markDeleting('going', { startedAt: 't', requestedBy: 'u1', mode: 'permanent' });
    gitea.replaceWebhook.mockClear();
    expect(await repos.repointWebhooks()).toEqual({ repointed: 1 });
    expect(gitea.replaceWebhook).toHaveBeenCalledTimes(1);
    expect(gitea.replaceWebhook).toHaveBeenCalledWith('koala-u1', 'shop', 'http://10.0.0.5:3001/webhooks/gitea/p1', decryptValue(made.webhookSecretEnc!, KEY));
  });

  it('makes a restored project\'s webhook again with a secret of its own, so its pushes build again', async () => {
    const { db, gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue(null);
    const made = await repos.createProject('u1', { id: 'p1', name: 'Shop', repo: 'shop', autoDeployOnBuild: true });
    gitea.replaceWebhook.mockClear();
    await repos.rehook('p1');
    const after = (await db.projects.getProjects()).find((project) => project.id === 'p1');
    expect(decryptValue(after!.webhookSecretEnc!, KEY)).not.toBe(decryptValue(made.webhookSecretEnc!, KEY));
    expect(gitea.replaceWebhook).toHaveBeenCalledWith('koala-u1', 'shop', 'http://10.0.0.5:3001/webhooks/gitea/p1', decryptValue(after!.webhookSecretEnc!, KEY));
  });

  it('removes a deleted project\'s webhook at once, so its pushes build nothing, and counts it', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue(null);
    await repos.createProject('u1', { id: 'p1', name: 'Shop', repo: 'shop', autoDeployOnBuild: true });
    gitea.removeWebhook.mockResolvedValue(1);
    expect(await repos.unhook('p1')).toBe(1);
    expect(gitea.removeWebhook).toHaveBeenCalledWith('koala-u1', 'shop', 'http://10.0.0.5:3001/webhooks/gitea/p1');
  });

  it('has no webhook to remove for a project with no repository', async () => {
    const { db, gitea, repos } = setUp();
    await db.projects.saveProject({ id: 'local', name: 'L', ownerId: 'u1', appType: 'local', roles: [], createdAt: 't' });
    expect(await repos.unhook('local')).toBe(0);
    expect(gitea.removeWebhook).not.toHaveBeenCalled();
  });

  it('makes no webhook for a project with no repository', async () => {
    const { db, gitea, repos } = setUp();
    await db.projects.saveProject({ id: 'local', name: 'L', ownerId: 'u1', appType: 'local', roles: [], createdAt: 't' });
    await repos.rehook('local');
    expect(gitea.replaceWebhook).not.toHaveBeenCalled();
  });

  it('moves nothing where Koala has no webhook address', async () => {
    const { gitea, make } = setUp({ webhook: undefined });
    expect(await make().repointWebhooks()).toEqual({ repointed: 0 });
    expect(gitea.replaceWebhook).not.toHaveBeenCalled();
  });
});

describe('making a project with a repository', () => {
  it('makes the repository, its build webhook and the record, deploying itself to the cluster Koala runs in unless told otherwise, and lays the starter in last', async () => {
    const { db, gitea, repos } = setUp({ defaultCluster: 'machine-koala' });
    gitea.findRepo.mockResolvedValue(null);
    const project = await repos.createProject('u1', { id: 'p1', name: ' My Shop ', repo: 'My Shop', language: 'odoo', autoDeployOnBuild: true, description: 'A shop', starter: [{ path: 'Dockerfile', content: 'FROM odoo' }] });
    expect(project).toMatchObject({ id: 'p1', name: 'My Shop', ownerId: 'u1', giteaOwner: 'koala-u1', giteaRepo: 'my-shop', language: 'odoo', appType: 'gitapp', targetClusterId: 'machine-koala', autoDeployOnBuild: true });
    expect(decryptValue(project.webhookSecretEnc!, KEY)).toMatch(/^[0-9a-f]{64}$/);
    expect(gitea.createRepoForUser).toHaveBeenCalledWith('koala-u1', 'my-shop', { private: true, description: 'A shop' });
    expect(gitea.replaceWebhook).toHaveBeenCalledWith('koala-u1', 'my-shop', 'http://10.0.0.5:3001/webhooks/gitea/p1', decryptValue(project.webhookSecretEnc!, KEY));
    expect(gitea.seedTemplate).toHaveBeenCalledWith('koala-u1', 'my-shop', [{ path: 'Dockerfile', content: 'FROM odoo' }]);
    expect((await db.projects.getProjects()).map((entry) => entry.id)).toEqual(['p1']);
  });

  it('names the project for its repository when no name is given, and keeps the cluster it was given', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue(null);
    const project = await repos.createProject('u1', { name: '  ', repo: 'shop', autoDeployOnBuild: false, targetClusterId: 'k3d-mine' });
    expect(project).toMatchObject({ name: 'shop', targetClusterId: 'k3d-mine', autoDeployOnBuild: false });
    expect(gitea.createRepoForUser).toHaveBeenCalledWith('koala-u1', 'shop', { private: true });
    expect(gitea.seedTemplate).not.toHaveBeenCalled();
  });

  it('leaves a repository that exists alone', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue({ owner: 'koala-u1', name: 'shop' });
    await repos.createProject('u1', { name: 'Shop', repo: 'shop', autoDeployOnBuild: true });
    expect(gitea.createRepoForUser).not.toHaveBeenCalled();
  });

  it('finishes what a failed attempt started: the project is kept, and the webhook is made again', async () => {
    const { db, gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue(null);
    gitea.replaceWebhook.mockRejectedValueOnce(new Error('Gitea is down'));
    await expect(repos.createProject('u1', { id: 'p1', name: 'My Shop', repo: 'my-shop', autoDeployOnBuild: true })).rejects.toThrow('Gitea is down');
    expect((await db.projects.getProjects())[0]).not.toHaveProperty('webhookSecretEnc');

    gitea.findRepo.mockResolvedValue({ owner: 'koala-u1', name: 'my-shop' });
    gitea.createRepoForUser.mockClear();
    const retried = await repos.createProject('u1', { id: 'p1', name: 'My Shop', repo: 'my-shop', autoDeployOnBuild: true });
    expect(gitea.createRepoForUser).not.toHaveBeenCalled();
    expect(gitea.replaceWebhook).toHaveBeenCalledTimes(2);
    expect(retried.webhookSecretEnc).toBeDefined();
    expect(await db.projects.getProjects()).toHaveLength(1);
  });

  it('returns a finished project as it is, and lays a starter on it when one is given', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue(null);
    const made = await repos.createProject('u1', { id: 'p1', name: 'Shop', repo: 'shop', autoDeployOnBuild: true });
    gitea.replaceWebhook.mockClear();
    expect(await repos.createProject('u1', { id: 'p1', name: 'Shop', repo: 'shop', autoDeployOnBuild: true })).toEqual(made);
    expect(gitea.replaceWebhook).not.toHaveBeenCalled();
    await repos.createProject('u1', { id: 'p1', name: 'Shop', repo: 'shop', autoDeployOnBuild: true, starter: [{ path: 'a', content: 'b' }] });
    expect(gitea.seedTemplate).toHaveBeenCalledWith('koala-u1', 'shop', [{ path: 'a', content: 'b' }]);
    expect(gitea.replaceWebhook).not.toHaveBeenCalled();
  });

  it('builds from a repository the person already has, without making one, and never from anyone else\'s', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.calledWith('koala-u1', 'shop').mockResolvedValueOnce(null);
    await expect(repos.createProject('u1', { name: 'Shop', repo: 'shop', existing: true, autoDeployOnBuild: false })).rejects.toThrow('You have no repository called "shop" to use; make it here instead.');
    expect(gitea.replaceWebhook).not.toHaveBeenCalled();
    gitea.findRepo.calledWith('koala-u1', 'shop').mockResolvedValue({ owner: 'koala-u1', name: 'shop' });
    const project = await repos.createProject('u1', { id: 'p2', name: 'Shop', repo: 'shop', existing: true, autoDeployOnBuild: false });
    expect(project).toMatchObject({ giteaOwner: 'koala-u1', giteaRepo: 'shop' });
    expect(gitea.createRepoForUser).not.toHaveBeenCalled();
  });

  it('refuses a second project on the same repository name, and one with nowhere to send pushes', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.mockResolvedValue(null);
    await repos.createProject('u1', { name: 'Shop', repo: 'shop', autoDeployOnBuild: true });
    await expect(repos.createProject('u1', { name: 'Shop again', repo: 'shop', autoDeployOnBuild: true })).rejects.toThrow('already have a project whose repository is called "shop"');
    const nowhere = setUp({ webhook: undefined });
    await expect(nowhere.repos.createProject('u1', { name: 'x', repo: 'x', autoDeployOnBuild: true })).rejects.toThrow('nothing says where their pushes are sent');
  });

  it('refuses a project id that is someone else\'s', async () => {
    const { db, repos } = setUp();
    await db.projects.saveProject({ id: 'p1', name: 'Theirs', ownerId: 'bo', giteaOwner: 'koala-bo', giteaRepo: 'theirs', appType: 'gitapp', roles: [], createdAt: 't' });
    await expect(repos.createProject('ann', { id: 'p1', name: 'Mine', repo: 'mine', autoDeployOnBuild: true })).rejects.toThrow('project p1 belongs to someone else');
  });

  it('is refused past the limit of projects a person may have', async () => {
    const { db, gitea, repos } = setUp();
    for (let index = 0; index < 50; index += 1) await db.projects.saveProject({ id: `p${index}`, name: `p${index}`, ownerId: 'ann', appType: 'local', roles: [], createdAt: 't' });
    await expect(repos.createProject('ann', { name: 'one more', repo: 'more', autoDeployOnBuild: true })).rejects.toThrow('limit 50');
    expect(gitea.createUserAccount).not.toHaveBeenCalled();
  });
});

describe('the other things done through a person\'s Gitea account', () => {
  it('writes a document into the project\'s repository, or says it has none', async () => {
    const { gitea, repos } = setUp();
    gitea.ensureFile.calledWith('koala-u1', 'shop', 'PLAN.md', '# plan', 'Add plan').mockResolvedValue(true);
    expect(await repos.writeDocument({ giteaOwner: 'koala-u1', giteaRepo: 'shop' }, 'PLAN.md', '# plan', 'Add plan')).toBe(true);
    await expect(repos.writeDocument({}, 'PLAN.md', 'x', 'm')).rejects.toThrow('This project has no repository to write a document to.');
  });

  it('reads a document of a person\'s own repository at the commit asked, and nothing from a repository or a file they lack', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.calledWith('koala-u1', 'shop').mockResolvedValue({ owner: 'koala-u1', name: 'shop' });
    gitea.findRepo.calledWith('koala-u1', 'missing').mockResolvedValue(null);
    gitea.getRawFile.calledWith('koala-u1', 'shop', 'docs/PLAN.md', 'c1').mockResolvedValue('# plan');
    gitea.getRawFile.calledWith('koala-u1', 'shop', 'gone.md', 'main').mockResolvedValue(null);

    expect(await repos.readDocument('u1', 'shop', 'docs/PLAN.md', 'c1')).toEqual({ owner: 'koala-u1', repo: 'shop', content: '# plan' });
    expect(await repos.readDocument('u1', 'shop', 'gone.md', 'main')).toBeNull();
    expect(await repos.readDocument('u1', 'missing', 'docs/PLAN.md', 'main')).toBeNull();
    expect(gitea.getRawFile).toHaveBeenCalledTimes(2);
  });

  it('puts a document on the branch asked in a person\'s own repository, handing back its commit, and refuses one they lack', async () => {
    const { gitea, repos } = setUp();
    gitea.findRepo.calledWith('koala-u1', 'shop').mockResolvedValue({ owner: 'koala-u1', name: 'shop' });
    gitea.findRepo.calledWith('koala-u1', 'missing').mockResolvedValue(null);
    gitea.putFile.calledWith('koala-u1', 'shop', 'docs/PLAN.md', '# plan', 'Plan it', 'draft').mockResolvedValue({ changed: true, commit: 'c1' });

    expect(await repos.putDocument('u1', 'shop', 'docs/PLAN.md', '# plan', 'Plan it', 'draft')).toEqual({ changed: true, commit: 'c1' });
    await expect(repos.putDocument('u1', 'missing', 'docs/PLAN.md', '# plan', 'Plan it', 'main')).rejects.toThrow('There is no repository "missing" to write docs/PLAN.md to.');
    expect(gitea.putFile).toHaveBeenCalledTimes(1);
  });

  it('merges a branch in a person\'s own repository under the title and words given, and says how it went', async () => {
    const { gitea, repos } = setUp();
    gitea.mergeBranch.mockResolvedValueOnce('merged').mockResolvedValueOnce('conflict');
    const asked = { ownerId: 'u1', repo: 'shop', head: 'draft', base: 'main', title: 'Land the draft', body: 'Its story is done.' };
    expect([await repos.mergeDocuments(asked), await repos.mergeDocuments(asked)]).toEqual(['merged', 'conflict']);
    expect(gitea.mergeBranch).toHaveBeenCalledWith('koala-u1', 'shop', 'draft', 'main', { title: 'Land the draft', body: 'Its story is done.' });
  });

  it('deletes a branch of a person\'s own repository, passing on why Gitea would not', async () => {
    const { gitea, repos } = setUp();
    await repos.deleteBranch({ ownerId: 'u1', repo: 'shop', branch: 'draft' });
    expect(gitea.deleteBranch.mock.calls).toEqual([['koala-u1', 'shop', 'draft']]);
    gitea.deleteBranch.mockRejectedValueOnce(new Error('the branch is protected'));
    await expect(repos.deleteBranch({ ownerId: 'u1', repo: 'shop', branch: 'main' })).rejects.toThrow('the branch is protected');
  });
});

describe('the token a person\'s files are read and written with', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('is each person\'s own, used again for half an hour, then made anew', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T09:00:00.000Z') });
    const { db, gitea, repos } = setUp();
    const HALF_AN_HOUR = 30 * 60_000;
    let made = 0;
    gitea.createPushToken.mockImplementation(async (username) => { made += 1; return { name: `push-${made}`, token: `${username}-token-${made}` }; });

    expect(await repos.editorCredential('u1')).toEqual({ token: 'koala-u1-token-1', username: 'koala-u1' });
    expect(gitea.createPushToken).toHaveBeenCalledWith('koala-u1', decryptValue((await db.projects.getGiteaAccount('u1'))!.passwordEnc, KEY));
    expect(await repos.editorCredential('u2')).toEqual({ token: 'koala-u2-token-2', username: 'koala-u2' });
    vi.setSystemTime(Date.now() + HALF_AN_HOUR - 1);
    expect(await repos.editorCredential('u1')).toEqual({ token: 'koala-u1-token-1', username: 'koala-u1' });
    vi.setSystemTime(Date.now() + 1);
    expect(await repos.editorCredential('u1')).toEqual({ token: 'koala-u1-token-3', username: 'koala-u1' });
  });
});

documentsThroughAnAccountBehaviour(async () => memoryDatabase());
