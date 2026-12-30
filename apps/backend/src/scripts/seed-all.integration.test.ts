import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MongoClient, type Db } from 'mongodb';
import { clientOptionsFor, mongoProcess } from '@koala/environments/mongo';
import { testMongoPlace } from '@koala/environments/testing';
import { leaseMongo } from '../platform/lib/mongo-lease.js';
import { describe, it, expect, inject } from 'vitest';
import { looksEncrypted } from '../platform/lib/crypto.js';
import { MongoDB } from '../platform/lib/mongo-db.js';
import { TEST_DATA_KEY, testDatabase, testDatabaseName } from '../platform/lib/test-database.js';
import { seedAll, seedHere } from './seed-all.js';
import { nodeProcesses } from '@koala/engine-core/node-processes';
import { testKeyEnv } from '../platform/testing/keys.js';
import { mongoTarget } from '../platform/lib/mongo-target.js';

const SEED_KEY = TEST_DATA_KEY;

async function onItsOwnDatabase(body: (db: MongoDB, raw: Db) => Promise<void>): Promise<void> {
  const name = testDatabaseName();
  const db = new MongoDB({ mongo: mongoTarget({ MONGO_URI: `${inject('mongoUri')}${name}` }), dataKey: SEED_KEY });
  const { client, release } = await leaseMongo(inject('mongoUri'));
  try {
    await db.init();
    await body(db, client.db(name));
  } finally {
    await db.dropDatabase();
    await db.close();
    await release();
  }
}

describe('the seed step, the one owner of the instance\'s Mongo', () => {
  it('makes a fresh Mongo a replica set with a primary, then seeds it, so every process after it only waits for that', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'koala-seed-'));
    const mongo = mongoProcess(await testMongoPlace(join(folder, 'mongo')));
    await mongo.start({}, { line: () => undefined });
    const uri = `${mongo.uri()}koala`;
    try {
      await seedHere({ mongo: mongoTarget({ MONGO_URI: uri }), dataKey: SEED_KEY });
      const asked = await new MongoClient(uri, clientOptionsFor(uri)).connect();
      try {
        expect(await asked.db('admin').command({ hello: 1 })).toMatchObject({ setName: 'rs0', isWritablePrimary: true });
        expect(await asked.db('koala').collection('appSpecs').countDocuments()).toBeGreaterThan(0);
      } finally {
        await asked.close();
      }
    } finally {
      await mongo.remove({}, { line: () => undefined });
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe('the seed step run as its Job runs it', () => {
  it('stops saying it failed and why, when the instance\'s Mongo cannot be reached, so its Job fails with the reason in its log', async () => {
    const ran = await nodeProcesses.run({
      command: join(import.meta.dirname, '..', '..', '..', '..', 'node_modules', '.bin', 'tsx'),
      args: [join(import.meta.dirname, 'seed-all.ts')],
      env: { PATH: process.env.PATH ?? '', ...testKeyEnv('seed-step'), MONGO_URI: 'mongodb://127.0.0.1:1/koala?serverSelectionTimeoutMS=500' },
    });
    expect(ran.code).toBe(1);
    expect(ran.stderr).toContain('[seed] failed:');
    expect(ran.stderr).toContain('ECONNREFUSED');
  });
});

describe('seed-all', () => {
  it('fills every catalogue the platform expects to find in the database', async () => {
    const db = await testDatabase();

    const { removedBuiltInProcedures, removedBuiltInPersonas, agentHandOffListsMoved, handOffGrantsWritten, agentToolListsMoved, toolGrantsWritten, builtInCopiesDropped, agentServerListsMoved, servingToolsMoved, mcpToolKindsMoved, treeVersionsStamped, toolsNamingNeeds, serversNamingNeeds, dependenciesMade, releasesMarkedTold, deploymentSecretsSealed, inviteCodesHashed, clientFilesForgotten, shareTokensSealed, unkeptAttachmentsDropped, clusterProvidersDropped, githubCredentialsDropped, joinTokensDropped, vllmLatestPinned, approveAskDropped, runReadsDated, appsKeptPublic, versionsKept, ...counts } = await seedAll(db);
    expect(versionsKept, 'an empty database has nothing of anyone\'s to keep a version of').toBe(0);
    expect(approveAskDropped).toBe(0);
    expect(appsKeptPublic, 'an empty database has no app from before apps were private by default').toBe(0);
    expect(runReadsDated, 'an empty database has no read times stored as text').toBe(0);
    expect(clusterProvidersDropped).toBe(0);
    expect(vllmLatestPinned).toBe(0);
    expect(githubCredentialsDropped).toBe(0);
    expect(joinTokensDropped).toBe(0);
    expect(unkeptAttachmentsDropped).toBe(0);
    expect([agentServerListsMoved, servingToolsMoved, mcpToolKindsMoved, treeVersionsStamped, toolsNamingNeeds, serversNamingNeeds, dependenciesMade, releasesMarkedTold, deploymentSecretsSealed, inviteCodesHashed, clientFilesForgotten, shareTokensSealed]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(removedBuiltInProcedures).toBe(0);
    expect(removedBuiltInPersonas).toBe(0);
    expect(agentToolListsMoved).toBe(0);
    expect(toolGrantsWritten).toBe(0);
    expect([agentHandOffListsMoved, handOffGrantsWritten]).toEqual([0, 0]);
    expect(builtInCopiesDropped).toBe(0);
    for (const [name, n] of Object.entries(counts)) {
      expect(n, `${name} seeded nothing`).toBeGreaterThan(0);
    }
  });

  it('takes, once, the old ask setting off the approve node of every saved procedure', async () => {
    const db = await testDatabase();
    const source = (ask: string | undefined) => JSON.stringify({ schema: 2, id: 'mine', start: 'approve', nodes: [{ id: 'approve', kind: 'approve-tool-calls', settings: ask ? { ask } : {}, position: { x: 0, y: 0 } }], wires: [], flow: [], groups: [] });
    await db.engine.saveProcedure({ id: 'mine', ownerId: 'ann', version: '1', source: source('never'), updatedAt: 'then' });

    expect(await seedAll(db)).toMatchObject({ approveAskDropped: 1 });
    expect((JSON.parse((await db.engine.getProcedure('ann', 'mine'))!.source) as { nodes: { settings: unknown }[] }).nodes[0]!.settings).toEqual({});
    await db.engine.saveProcedure({ id: 'mine', ownerId: 'ann', version: '2', source: source('always'), updatedAt: 'later' });
    expect(await seedAll(db)).toMatchObject({ approveAskDropped: 0 });
  });

  it('drops, once, every chat attachment that names a path and no kept file, keeping the message', async () => {
    const db = await testDatabase();
    const at = '2026-01-01T00:00:00.000Z';
    const kept = { fileId: 'f1', name: 'brief.pdf' };
    await db.engine.saveConversation({ id: 'chat', ownerId: 'ann', title: 'A chat', createdAt: at, updatedAt: at, messages: [
      { role: 'user', content: 'see these', at, attachments: [kept, { name: 'old.pdf', path: 'attachments/old.pdf' } as never] },
      { role: 'user', content: 'and this', at, attachments: [{ name: 'gone.png', path: 'chats/gone.png' } as never] },
    ] });

    expect(await seedAll(db)).toMatchObject({ unkeptAttachmentsDropped: 1 });
    await db.engine.appendMessage('ann', 'chat', { role: 'user', content: 'later', at, attachments: [{ name: 'after.pdf', path: 'a.pdf' } as never] });
    expect(await seedAll(db)).toMatchObject({ unkeptAttachmentsDropped: 0 });
    expect((await db.engine.getConversation('ann', 'chat'))?.messages).toEqual([
      { role: 'user', content: 'see these', at, attachments: [kept] },
      { role: 'user', content: 'and this', at },
      { role: 'user', content: 'later', at, attachments: [{ name: 'after.pdf', path: 'a.pdf' }] },
    ]);
  });

  it('forgets every GitHub token saved under Settings › Connections once, keeping the other credentials', async () => {
    const db = await testDatabase();
    await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: '2026-01-01T00:00:00.000Z', credentials: { github: { token: 'sealed' }, huggingface: { hfToken: 'sealed-hf' } } } as never);

    expect(await seedAll(db)).toMatchObject({ githubCredentialsDropped: 1 });
    expect(await seedAll(db)).toMatchObject({ githubCredentialsDropped: 0 });
    expect((await db.accounts.getUserById('ann'))?.credentials).toEqual({ huggingface: { hfToken: 'sealed-hf' } });
  });

  it('keeps only a hash of every invite code already stored, and gives an unused one two weeks from now', async () => {
    const db = await testDatabase();
    await db.accounts.saveInvite({ id: 'old', code: 'OLDCODE', createdBy: 'ann', createdAt: '2026-01-01T00:00:00.000Z' });
    await db.accounts.saveInvite({ id: 'spent', code: 'SPENT', createdBy: 'ann', createdAt: '2026-01-01T00:00:00.000Z', usedBy: 'bo', usedAt: '2026-01-02T00:00:00.000Z' });

    expect(await seedAll(db)).toMatchObject({ inviteCodesHashed: 2 });
    expect(await seedAll(db)).toMatchObject({ inviteCodesHashed: 0 });
    const stored = await db.accounts.getInvites();
    expect(stored.some((invite) => invite.code !== undefined)).toBe(false);
    expect((await db.accounts.getInviteByCode('OLDCODE'))?.expiresAt).toBeDefined();
    expect((await db.accounts.getInviteByCode('SPENT'))).toMatchObject({ usedBy: 'bo' });
    expect((await db.accounts.getInviteByCode('SPENT'))?.expiresAt).toBeUndefined();
  });

  it('moves an agent stored with its own tool list onto grants, once', async () => {
    const db = await testDatabase();
    await db.engine.saveEnginePersona({ slug: 'helper', ownerId: 'user-1', name: 'Helper', tools: ['read_file'] } as never);

    expect(await seedAll(db)).toMatchObject({ agentToolListsMoved: 1, toolGrantsWritten: 1 });
    expect(await seedAll(db)).toMatchObject({ agentToolListsMoved: 0, toolGrantsWritten: 0 });
    expect((await db.engine.getToolGrants('user-1')).map((grant) => grant.tool)).toEqual(['read_file']);
  });

  it('moves an agent stored with its own list of agents it hands work to onto hand-off grants, once, keeping its tool list for the tool move', async () => {
    const db = await testDatabase();
    await db.engine.saveEnginePersona({ slug: 'helper', ownerId: 'user-1', name: 'Helper', agents: ['research'], tools: ['read_file'] } as never);

    expect(await seedAll(db)).toMatchObject({ agentHandOffListsMoved: 1, handOffGrantsWritten: 1, agentToolListsMoved: 1, toolGrantsWritten: 1 });
    expect(await seedAll(db)).toMatchObject({ agentHandOffListsMoved: 0, handOffGrantsWritten: 0 });
    expect((await db.engine.getToolGrants('user-1')).map((grant) => [grant.tool, grant.kind ?? 'tool'])).toEqual(expect.arrayContaining([['research', 'agent'], ['read_file', 'tool']]));
  });

  it('moves an agent stored with its own list of MCP servers onto server grants, once', async () => {
    const db = await testDatabase();
    await db.engine.saveEnginePersona({ slug: 'helper', ownerId: 'user-1', name: 'Helper', mcp: ['gitea'] } as never);

    expect(await seedAll(db)).toMatchObject({ agentServerListsMoved: 1 });
    expect(await seedAll(db)).toMatchObject({ agentServerListsMoved: 0 });
    expect(await db.engine.getToolGrants('user-1')).toEqual([expect.objectContaining({ agent: 'helper', tool: 'gitea', kind: 'server' })]);
  });

  it('marks every release from before releases recorded what was told as told, once', async () => {
    const db = await testDatabase();
    await db.releases.saveOdooRelease({ id: 'r1', ownerId: 'bo', projectId: 'p1', pipelineRunId: 'b1', commit: 'aaa', image: 'img', state: 'live', startedAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:05:00.000Z' });
    await db.releases.saveOdooRelease({ id: 'r2', ownerId: 'bo', projectId: 'p1', pipelineRunId: 'b2', commit: 'bbb', image: 'img2', state: 'preview', startedAt: '2026-10-02T00:00:00.000Z', updatedAt: '2026-10-02T00:05:00.000Z', toldAt: '2026-10-02T00:00:00.000Z' });

    expect(await seedAll(db)).toMatchObject({ releasesMarkedTold: 1 });
    expect((await db.releases.getOdooReleases('bo', 'p1')).map((release) => [release.id, release.toldAt])).toEqual([['r2', '2026-10-02T00:00:00.000Z'], ['r1', '2026-10-01T00:05:00.000Z']]);
    expect(await seedAll(db)).toMatchObject({ releasesMarkedTold: 0 });
  });

  it('seals every deployment secret stored plain before sealing, once, and reads it back plain', async () => {
    await onItsOwnDatabase(async (db, raw) => {
      const deployments = raw.collection('deployments');
      await deployments.insertOne({ _id: 'old' as never, name: 'files', clusterId: 'c1', strategy: 'helm', status: 'running', ownerId: 'bo', minioRootPassword: 'from-before' });

      expect(await seedAll(db)).toMatchObject({ deploymentSecretsSealed: 1 });
      expect(looksEncrypted(String((await deployments.findOne({ _id: 'old' as never }))?.minioRootPassword))).toBe(true);
      expect((await db.infrastructure.getDeployments()).find((d) => d.id === 'old')?.minioRootPassword).toBe('from-before');
      expect(await seedAll(db)).toMatchObject({ deploymentSecretsSealed: 0 });
    });
  });

  it('forgets which files a project shared with its clients, now that clients see every file, once', async () => {
    await onItsOwnDatabase(async (db, raw) => {
      const projects = raw.collection('projects');
      await projects.insertMany([
        { _id: 'shared' as never, name: 'Shop', ownerId: 'bo', createdAt: '2026-10-01T00:00:00.000Z', clientFiles: ['designs'] },
        { _id: 'plain' as never, name: 'Blog', ownerId: 'bo', createdAt: '2026-10-01T00:00:00.000Z' },
      ]);

      expect(await seedAll(db)).toMatchObject({ clientFilesForgotten: 1 });
      expect(await projects.countDocuments({ clientFiles: { $exists: true } })).toBe(0);
      expect(await projects.countDocuments({})).toBe(2);
      expect(await seedAll(db)).toMatchObject({ clientFilesForgotten: 0 });
    });
  });

  it('writes nothing on a second run', async () => {
    const db = await testDatabase();
    await seedAll(db);

    const again = await seedAll(db);
    expect(Object.values(again).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('keeps pinned server images\' tool call parsers as pinned on every start, and preserves probed custom images', async () => {
    const db = await testDatabase();
    await db.models.saveImageToolParsers({ image: 'vllm/vllm-openai:custom', appType: 'vllm', parsers: ['my-own'], source: 'probed', discoveredAt: '2026-12-16T00:00:00.000Z' });
    expect((await seedAll(db)).toolCallParsers).toBe(4);
    const pinned = (await db.models.listImageToolParsers()).find((row) => row.source === 'pinned' && row.appType === 'vllm')!;
    await db.models.saveImageToolParsers({ ...pinned, parsers: ['changed'] });
    await db.models.saveImageToolParsers({ image: 'vllm/vllm-openai:v0.1.0@sha256:old', appType: 'vllm', parsers: ['hermes'], source: 'pinned', discoveredAt: '2026-12-15T00:00:00.000Z' });

    expect((await seedAll(db)).toolCallParsers).toBe(2);
    const rows = await db.models.listImageToolParsers();
    expect(rows.find((row) => row.image === pinned.image)?.parsers).toEqual(pinned.parsers);
    expect(rows.find((row) => row.image === 'vllm/vllm-openai:custom')).toMatchObject({ parsers: ['my-own'], source: 'probed' });
    expect(rows.map((row) => row.image)).not.toContain('vllm/vllm-openai:v0.1.0@sha256:old');
    expect(rows).toHaveLength(5);
  });

  it('drops the cluster providers Koala kept before it stopped making clusters, once, keeping everything else', async () => {
    await onItsOwnDatabase(async (db, raw) => {
      await raw.collection('clusterProviders').insertMany([{ _id: 'k3d' as never }, { _id: 'hetzner' as never }, { _id: 'digitalocean' as never }]);
      await raw.collection('clusters').insertOne({ _id: 'machine-desk' as never, name: 'desk', status: 'stopped' });

      expect(await seedAll(db)).toMatchObject({ clusterProvidersDropped: 3 });
      expect(await raw.listCollections({ name: 'clusterProviders' }).toArray()).toEqual([]);
      expect((await db.infrastructure.getClusters()).map((cluster) => cluster.id)).toEqual(['machine-desk']);
      expect(await seedAll(db)).toMatchObject({ clusterProvidersDropped: 0 });
    });
  });

  it('drops the join tokens install.sh used before Koala came to a machine only through its join, once, keeping the instances', async () => {
    await onItsOwnDatabase(async (db, raw) => {
      await raw.collection('instanceJoinTokens').insertMany([{ _id: 'a' as never, ownerId: 'ann', instanceId: 'inst-ann' }, { _id: 'b' as never, ownerId: 'bo', instanceId: 'inst-bo', move: true }]);
      await db.instances.saveInstance({ id: 'inst-ann', ownerId: 'ann', url: 'https://ann.example', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });

      expect(await seedAll(db)).toMatchObject({ joinTokensDropped: 2 });
      expect(await raw.listCollections({ name: 'instanceJoinTokens' }).toArray()).toEqual([]);
      expect((await db.instances.getInstances()).map((instance) => instance.id)).toEqual(['inst-ann']);
      expect(await seedAll(db)).toMatchObject({ joinTokensDropped: 0 });
    });
  });
});
