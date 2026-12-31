import { Readable } from 'node:stream';
import express from 'express';
import { mock } from 'vitest-mock-extended';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import { grantsOver } from '../../engine/testing/run-grants.js';
import { procedureServiceOn } from '../../engine/testing/procedure-service.js';
import { conversationsRouter } from '../../engine/routes/conversations.js';
import { engineRouter, type EngineRouterDeps } from '../../engine/routes/engine.js';
import { proceduresRouter } from '../../engine/routes/procedures.js';
import { turnsRouter } from '../../engine/routes/turns.js';
import { filesRouter } from '../../files/routes/files.js';
import { FileService } from '../../files/services/FileService.js';
import { storedFilesOn } from '../../files/testing/stored-files-twin.js';
import { COLLABORATOR_REACHES } from '../../projects/lib/collaborator-reaches.js';
import { projectReachIn } from '../../projects/lib/project-reach.js';
import { projectsRouter, type ProjectsRouterDeps } from '../../projects/routes/projects.js';
import type { Served } from './through-root.js';
import type { SignInWorld } from './root-sign-in-behaviour.js';

export async function koalaServesItsLists<S extends Served>(world: SignInWorld<S>, ownerId: string): Promise<{ ranAt: string; endedAt: string }> {
  const { instance: { app }, instanceDb: db } = world;
  const [ranAt, endedAt] = [60_000, 120_000].map((ago) => new Date(Date.now() - ago).toISOString()) as [string, string];
  const projectReach = projectReachIn(db.projects);
  const { files: stored } = storedFilesOn(db.files);
  const files = new FileService({ files: stored, shares: db.files });
  const grants = grantsOver(db.engine);

  await db.projects.saveProjectInfo({ id: 'p1', name: 'Shop', appType: 'gitapp', ownerId, createdAt: ranAt });
  await db.projects.saveProjectInfo({ id: 'p2', name: 'Diary', appType: 'gitapp', ownerId, createdAt: ranAt });
  const project = (await projectReach('p1', { kind: 'person', id: ownerId, claims: [{ role: 'person' }, { role: 'instance-owner' }] }, 'see'));
  if (!project.ok) throw new Error(project.error);
  await files.upload(ownerId, { kind: 'person' }, 'notes.txt', Readable.from(['mine']), 4, 'text/plain', { replace: false });
  await files.upload(ownerId, { kind: 'project', project: project.project }, 'docs/brief.txt', Readable.from(['shared']), 6, 'text/plain', { replace: false });
  for (const [runId, at] of [['run-ended', endedAt], ['run-going', ranAt]] as const) {
    await db.engine.appendTurnLog({ turnId: runId, ownerId, seq: 1, at, events: [{ type: 'run.started', runId, at, agentId: 'koala', loopId: 'interactive-chat' }] });
  }
  await grants.runEnded({ ownerId, runId: 'run-ended', agentSlug: 'koala', depth: 0, outcome: 'failed', reason: 'the model did not answer' });

  app.use('/api', projectsOnly(COLLABORATOR_REACHES, ownerId), express.json());
  app.use('/api/procedures', proceduresRouter({ procedures: procedureServiceOn(db) }));
  app.use('/api/turns', turnsRouter({
    log: {
      read: (owner, turnId, after) => db.engine.getTurnLog(owner, turnId, after), recent: (owner, since, limit) => db.engine.recentTurns(owner, since, limit),
      place: (turnId) => db.engine.turnPlace(turnId), aboutBuilds: (turnId) => db.engine.turnAboutBuilds(turnId),
    },
    projects: () => db.projects.getProjects(),
  }));
  app.use('/api/engine', engineRouter({ ...mock<Pick<EngineRouterDeps, 'runs' | 'approvals' | 'registry'>>(), conversations: () => db.engine.getConversations(), projects: () => db.projects.getProjects(), endings: { list: (owner, runIds) => grants.endings(owner, runIds) } }));
  app.use('/api/projects', projectsRouter({ ...mock<Omit<ProjectsRouterDeps, 'db' | 'projectReach'>>(), db, projectReach }));
  app.use('/api/files', filesRouter({ files, projectReach, getOwnedConversation: (owner, id) => db.engine.getConversation(owner, id), picture: async () => { throw new Error('no picture is fetched here'); } }));
  app.use('/api/conversations', conversationsRouter({ db, ownedConversations: async (person) => (await db.engine.getConversations()).filter((held) => held.ownerId === person) }));
  return { ranAt, endedAt };
}
