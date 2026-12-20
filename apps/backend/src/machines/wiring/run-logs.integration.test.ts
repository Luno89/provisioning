import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io as connect } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import type { MongoDB } from '../../platform/lib/mongo-db.js';
import { COLLABORATOR_ROLE, principalOf, type Claim } from '../../platform/lib/permissions.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { closedAfterEach, servedBrowserSockets, until } from '../testing/wiring-world.js';

const fresh = await emptiedEachTime();
const person = (id: string): UserMetadata => ({ id, email: `${id}@koala.test`, twoFactorEnabled: false, emailVerified: true, createdAt: new Date().toISOString() });
const PEOPLE: Record<string, UserMetadata> = { 'session=bo': person('bo'), 'session=al': person('al'), 'session=cy': person('cy'), 'session=di': person('di') };
const MEMBERSHIPS: Record<string, Claim[]> = {
  'session=cy': [{ role: 'collaborator', project: 'bo-shop' }],
  'session=di': [{ role: 'collaborator', project: 'bo-shop', minus: ['see-builds'] }],
};
const closers = closedAfterEach();

const signedInAs = (cookie: string | undefined) => {
  const user = cookie ? PEOPLE[cookie] : undefined;
  if (!user) return undefined;
  const principal = principalOf(user, { role: 'instance', instanceOwnerId: 'bo' });
  return { user, principal: { ...principal, claims: [...principal.claims, ...(MEMBERSHIPS[cookie!] ?? [])] }, sessionId: `${user.id}-session`, sessionAt: Date.now() };
};

const koalaServing = async (db: MongoDB): Promise<string> => (await servedBrowserSockets(db, signedInAs, 'bo', closers)).url;

async function browserOf(url: string, cookie: string): Promise<{ join(id: string): void; heard: string[]; denied: unknown[] }> {
  const socket = connect(url, { extraHeaders: { cookie }, transports: ['websocket'], reconnection: false, forceNew: true });
  closers.push(() => { socket.close(); });
  const heard: string[] = [];
  const denied: unknown[] = [];
  socket.on('log', (text: string) => { heard.push(text); });
  socket.on('room-denied', (said: unknown) => { denied.push(said); });
  await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('connect_error', reject); });
  return { join: (id) => { socket.emit('join-room', id); }, heard, denied };
}

async function bosBuild(runId: string): Promise<{ url: string; logFile: string }> {
  const db = await fresh();
  const url = await koalaServing(db);
  const folder = await mkdtemp(path.join(tmpdir(), 'koala-run-logs-'));
  closers.push(() => rm(folder, { recursive: true, force: true }));
  const logFile = path.join(folder, `${runId}.log`);
  await writeFile(logFile, 'cloning bo-shop\n');
  await db.projects.saveProject({ id: 'bo-shop', name: 'bo-shop', ownerId: 'bo', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: new Date().toISOString() });
  await db.releases.savePipelineRun({ id: runId, projectId: 'bo-shop', commitSha: 'abc123', ref: 'main', status: 'running', logFile, startedAt: new Date().toISOString() });
  return { url, logFile };
}

describe('a person following a build\'s log in the browser', () => {
  it('sees the lines the build wrote so far and each line it writes after, and someone else sees none of it', async () => {
    const { url, logFile } = await bosBuild('run-1');

    const bo = await browserOf(url, 'session=bo');
    bo.join('run-1');
    await until(async () => (bo.heard.join('').includes('cloning bo-shop\n') ? true : undefined));
    await appendFile(logFile, 'building the image\n');
    await until(async () => (bo.heard.join('').includes('building the image\n') ? true : undefined));
    expect(bo.heard.join('')).toBe('cloning bo-shop\nbuilding the image\n');

    const al = await browserOf(url, 'session=al');
    al.join('run-1');
    expect(await until(async () => al.denied[0])).toEqual({ id: 'run-1' });
    expect(al.heard).toEqual([]);
  });

  it('lets someone on the build\'s project follow it while their role lets them see builds, and refuses one whose role does not', async () => {
    const { url } = await bosBuild('run-2');

    const cy = await browserOf(url, 'session=cy');
    cy.join('run-2');
    expect(await until(async () => (cy.heard.join('').includes('cloning bo-shop\n') ? 'followed' : cy.denied.length > 0 ? 'refused' : undefined))).toBe('followed');

    const di = await browserOf(url, 'session=di');
    di.join('run-2');
    expect(await until(async () => di.denied[0])).toEqual({ id: 'run-2' });
    expect(di.heard).toEqual([]);
  });
});
