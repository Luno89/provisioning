#!/usr/bin/env tsx

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createDatabase, databaseSettingsFrom, ensureReplicaSet, mongoClientFor, type Database, type DatabaseSettings, inviteExpiry, runOnce, type MigrationLedger } from '../platform/index.js';
import { seedBindingTypes, seedAppSpecs, seedConstructBackedTypes, VLLM_VERSION } from '../infrastructure/index.js';
import { seedTreeTypes, stampTreeVersions } from '../projects/index.js';
import {
  seedWorkspaceImages, retireStoredBuiltInProcedures, retireStoredBuiltInPersonas, seedEngineTools,
  migrateAgentHandOffs, migrateAgentTools, migrateMcpServers, migrateToDependencies, APPROVE_ASK_MIGRATION, dropApproveAskSetting, procedureSavesFor,
} from '../engine/index.js';
import { directoryFromDatabase } from '../engine-host/registries/agent-directory.js';
import { seedToolCallParsers } from '../models/index.js';
import { failedStep } from './failed-step.js';
import { SHIPPED_DEPENDENCIES } from '../extensions/workspace-dependencies.js';
import { seededGrants, seededPersonas } from '../extensions/seeds.js';

export async function seedAll(db: Database) {
  const counts: Record<string, number> = {};
  counts.bindingTypes = await seedBindingTypes(db.infrastructure);
  counts.workspaceImages = await seedWorkspaceImages(db.engine);
  counts.treeTypes = await seedTreeTypes(db.projects);
  const ledger: MigrationLedger = db.platform;
  const now = new Date().toISOString();
  counts.treeVersionsStamped = (await runOnce(ledger, 'tree-versions', now, async () => ({ stamped: await stampTreeVersions(db.projects) }))).stamped ?? 0;
  counts.releasesMarkedTold = (await runOnce(ledger, 'release-told-at', now, async () => ({ marked: await db.releases.markOdooReleasesTold() }))).marked ?? 0;
  counts.deploymentSecretsSealed = (await runOnce(ledger, 'deployment-secrets-sealed', now, async () => ({ sealed: await db.infrastructure.sealDeploymentSecrets() }))).sealed ?? 0;
  counts.vllmLatestPinned = (await runOnce(ledger, 'vllm-latest-pinned', now, async () => ({ pinned: await db.infrastructure.pinVllmLatest(VLLM_VERSION) }))).pinned ?? 0;
  counts.appsKeptPublic = (await runOnce(ledger, 'apps-before-private-stay-public', now, async () => ({ kept: await db.infrastructure.keepOlderAppsPublic() }))).kept ?? 0;
  counts.shareTokensSealed = (await runOnce(ledger, 'share-tokens-sealed', now, async () => ({ sealed: await db.files.sealShareTokens() }))).sealed ?? 0;
  counts.inviteCodesHashed = (await runOnce(ledger, 'invite-codes-hashed', now, async () => ({ hashed: await db.accounts.hashInviteCodes(inviteExpiry(new Date(now))) }))).hashed ?? 0;
  counts.unkeptAttachmentsDropped = (await runOnce(ledger, 'unkept-attachments-dropped', now, async () => ({ conversations: await db.engine.dropUnkeptAttachments() }))).conversations ?? 0;
  counts.runReadsDated = (await runOnce(ledger, 'run-reads-dated', now, async () => ({ dated: await db.engine.dateRunReads() }))).dated ?? 0;
  counts.clientFilesForgotten = (await runOnce(ledger, 'client-files-forgotten', now, async () => ({ forgotten: await db.projects.forgetClientFiles() }))).forgotten ?? 0;
  counts.clusterProvidersDropped = (await runOnce(ledger, 'cluster-providers-dropped', now, async () => ({ dropped: await db.infrastructure.dropClusterProviders() }))).dropped ?? 0;
  counts.githubCredentialsDropped = (await runOnce(ledger, 'github-credentials-dropped', now, async () => ({ dropped: await db.accounts.dropGitHubCredentials() }))).dropped ?? 0;
  counts.joinTokensDropped = (await runOnce(ledger, 'join-tokens-dropped', now, async () => ({ dropped: await db.instances.dropJoinTokens() }))).dropped ?? 0;
  counts.approveAskDropped = (await runOnce(ledger, APPROVE_ASK_MIGRATION, now, () => dropApproveAskSetting(db.engine, now))).procedures ?? 0;
  counts.appSpecs = await seedAppSpecs(db.infrastructure);
  counts.toolCallParsers = await seedToolCallParsers(db.models);
  counts.constructBackedTypes = await seedConstructBackedTypes(db.infrastructure);
  counts.removedBuiltInProcedures = await retireStoredBuiltInProcedures(db.engine);
  counts.engineTools = await seedEngineTools(db.engine);
  counts.removedBuiltInPersonas = await retireStoredBuiltInPersonas(db.engine);
  Object.assign(counts, { agentHandOffListsMoved: 0, handOffGrantsWritten: 0 }, await runOnce(ledger, 'hand-off-grants', now, async () => {
    const moved = await migrateAgentHandOffs(db.engine, seededPersonas(), now);
    return { agentHandOffListsMoved: moved.agents, handOffGrantsWritten: moved.granted + moved.revoked };
  }));
  Object.assign(counts, { agentToolListsMoved: 0, toolGrantsWritten: 0, builtInCopiesDropped: 0 }, await runOnce(ledger, 'tool-grants', now, async () => {
    const moved = await migrateAgentTools(db.engine, seededPersonas(), seededGrants(), now);
    return { agentToolListsMoved: moved.agents, toolGrantsWritten: moved.granted + moved.revoked, builtInCopiesDropped: moved.copiesDropped };
  }));
  Object.assign(counts, { agentServerListsMoved: 0, servingToolsMoved: 0, mcpToolKindsMoved: 0 }, await runOnce(ledger, 'mcp-servers', now, async () => {
    const servers = await migrateMcpServers(db, now);
    return { agentServerListsMoved: servers.agentServerListsMoved, servingToolsMoved: servers.servingToolsMoved, mcpToolKindsMoved: servers.toolKindsMoved };
  }));
  Object.assign(counts, { toolsNamingNeeds: 0, serversNamingNeeds: 0, dependenciesMade: 0 }, await runOnce(ledger, 'workspace-dependencies', now, async () => {
    const needs = await migrateToDependencies(db, SHIPPED_DEPENDENCIES);
    for (const left of needs.left) console.warn(`[seed] left as it was: ${left}`);
    return { toolsNamingNeeds: needs.toolsMoved, serversNamingNeeds: needs.serversMoved, dependenciesMade: needs.dependenciesMade };
  }));
  counts.versionsKept = (await runOnce(ledger, 'definition-versions', now, async () => {
    const directory = directoryFromDatabase(db);
    let kept = await procedureSavesFor(db).keepAsTheyStand(await db.engine.getProcedures());
    for (const owner of await db.accounts.getUsers()) kept += await directory.keepAsTheyStand(owner.id);
    return { kept };
  })).kept ?? 0;
  return counts;
}

export async function seedHere(database: DatabaseSettings): Promise<void> {
  const owner = await mongoClientFor(database.mongo.uri).connect();
  try {
    await ensureReplicaSet(owner);
  } finally {
    await owner.close();
  }
  const db = createDatabase(database);
  await db.init();
  try {
    const counts = await seedAll(db);
    const written = Object.entries(counts).filter(([, n]) => n > 0);
    console.log(written.length
      ? `[seed] ${written.map(([k, n]) => `${k}=${n}`).join(' ')}`
      : '[seed] everything already up to date');
  } finally {
    await db.close();
  }
}

if (process.argv[1]?.endsWith('seed-all.ts')) {
  dotenv.config({ path: resolve(fileURLToPath(import.meta.url), '../../../.env'), quiet: true });
  seedHere(databaseSettingsFrom(process.env)).catch(failedStep('seed'));
}
