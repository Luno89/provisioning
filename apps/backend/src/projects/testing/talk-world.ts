import { Router } from 'express';
import type { Conversation, ConversationMessage } from '../../engine/index.js';
import { COLLABORATOR_ROLE, type Database } from '../../platform/index.js';
import type { ProjectRole } from '../../platform/lib/permissions.js';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { COLLABORATOR_REACHES } from '../lib/collaborator-reaches.js';

export const REVIEWER: ProjectRole = { id: 'reviewer', name: 'Reviewer', actions: ['message'] };

export const ANN: HarnessUser = { id: 'ann', email: 'ann@example.com' };
export const BO: HarnessUser = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] };
export const LEE: HarnessUser = { id: 'lee', email: 'lee@example.com', collaboratesOn: [{ project: 'p1', as: 'reviewer' }] };
export const CY: HarnessUser = { id: 'cy', email: 'cy@example.com', collaboratesOn: ['p2'] };

export const at = (minute: number): string => `2026-12-28T10:${String(minute).padStart(2, '0')}:00.000Z`;
export const by = (author: string, content: string, minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({ id: `${author}-${minute}`, role: 'user', author: { kind: 'person', id: author }, content, at: at(minute), ...over });
export const koala = (content: string, minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({ id: `koala-${minute}`, role: 'assistant', content, at: at(minute), ...over });

export interface AnnsKoala {
  db: ReturnType<typeof memoryDatabase>;
  app: InProcessRoutes;
  room: (id: string, messages: ConversationMessage[], over?: Partial<Conversation>) => Promise<unknown>;
}

export const signedIn = (app: InProcessRoutes, user: HarnessUser): InProcessRoutes => {
  app.setUser(user);
  return app;
};

export const answered = async (sent: Promise<{ status: number; data: unknown }>): Promise<{ status: number; data: unknown }> => {
  const { status, data } = await sent;
  return { status, data };
};

export async function annsKoala(router: (db: Database, reached: Router) => Router): Promise<AnnsKoala> {
  const db = memoryDatabase();
  for (const id of ['p1', 'p2']) await db.projects.saveProject({ id, name: id === 'p1' ? 'Shop' : 'Garden', ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE, REVIEWER], createdAt: 't' });
  await db.projects.saveTree({ id: 't1', ownerId: 'ann', name: 'Shop', type: 'software', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
  for (const { id, email } of [ANN, BO, LEE, CY]) await db.accounts.saveUser({ id, email, emailVerified: true, twoFactorEnabled: false, createdAt: 't' } as never);
  const app = await routesInProcess({ prefix: '/api', db, user: ANN, router: () => router(db, Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann'))) });
  return { db, app, room: (id, messages, over = {}) => db.engine.saveConversation({ id, ownerId: 'ann', title: id, projectId: 'p1', messages, createdAt: at(0), updatedAt: at(0), ...over }) };
}
