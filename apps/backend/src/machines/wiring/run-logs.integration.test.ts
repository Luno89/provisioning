import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io as connect } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import type { MongoDB } from '../../platform/lib/mongo-db.js';
import { principalOf } from '../../platform/lib/permissions.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { closedAfterEach, servedBrowserSockets, until } from '../testing/wiring-world.js';

const fresh = await emptiedEachTime();
const person = (id: string): UserMetadata => ({ id, email: `${id}@koala.test`, twoFactorEnabled: false, emailVerified: true, createdAt: new Date().toISOString() });
const PEOPLE: Record<string, UserMetadata> = { 'session=bo': person('bo'), 'session=al': person('al') };
const closers = closedAfterEach();

const signedInAs = (cookie: string | undefined) => {
  const user = cookie ? PEOPLE[cookie] : undefined;
  return user ? { user, principal: principalOf(user, { role: 'instance', instanceOwnerId: 'bo' }), sessionId: `${user.id}-session`, sessionAt: Date.now() } : undefined;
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

describe('a person following a build\'s log in the browser', () => {
  it('sees the lines the build wrote so far and each line it writes after, and someone else sees none of it', async () => {
    const db = await fresh();
    const url = await koalaServing(db);
    const folder = await mkdtemp(path.join(tmpdir(), 'koala-run-logs-'));
    closers.push(() => rm(folder, { recursive: true, force: true }));
    const logFile = path.join(folder, 'run-1.log');
    await writeFile(logFile, 'cloning bo-shop\n');
    await db.projects.saveProject({ id: 'bo-shop', name: 'bo-shop', ownerId: 'bo', createdAt: new Date().toISOString() } as never);
    await db.releases.savePipelineRun({ id: 'run-1', projectId: 'bo-shop', commitSha: 'abc123', ref: 'main', status: 'running', logFile, startedAt: new Date().toISOString() });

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
});
