import type { Worker } from '@temporalio/worker';
import { createWorker } from '@koala/engine-core/temporal';
import { createEventBus, type EngineEvent, type EventBus } from '@koala/agent-engine';
import { createStreamActivities, type StreamServices } from './activities.js';
import { DEFAULT_STREAM_TASK_QUEUE } from './contracts.js';
import { sharedPayloadBlobs } from '../../platform/lib/db-interface.js';
import type { PlatformKeys } from '../../platform/index.js';
import { connectTemporalWorker } from '../../platform/lib/temporal-connection.js';
import type { TemporalPlace } from '@koala/engine-core/temporal-dial';
import { givenDeletingMarks } from '../../platform/lib/temporal-client.js';
import { PROJECT_PEOPLE_CHANGED } from '../../instances/index.js';
import { TurnLogWriter, type TurnLogEntry } from '../../engine/index.js';
import { PROJECT_DELETION, ProjectDeletionNotices, type ProjectDeletionEvent, type ProjectDeletionNoticesDeps } from '../../projects/index.js';

export interface SocketLike {
  to(room: string): { emit(event: string, ...args: unknown[]): unknown };
}

export const userRoom = (ownerId: string): string => `user:${ownerId}`;
export const collaboratorsRoom = (ownerId: string): string => `collaborators-of:${ownerId}`;
export const projectRoom = (projectId: string): string => `project:${projectId}`;

export interface StreamWorkerOptions {
  services: Omit<StreamServices, 'bus'>;
  io: SocketLike;
  turnLogs: { appendTurnLog(entry: TurnLogEntry): Promise<void>; lastTurnLogSeq(turnId: string): Promise<number> };
  deletions: Omit<ProjectDeletionNoticesDeps, 'emit'>;
  connection: { temporal: TemporalPlace; keys: Pick<PlatformKeys, 'temporal' | 'payload'> };
  taskQueue?: string | undefined;
}

export const TURN_LOG_CHANNEL = 'turn-log';
export const GROVE_CHANGED = 'grove-changed';

export const notifyGroveChanged = (io: SocketLike) => (ownerId: string): void => {
  io.to(userRoom(ownerId)).emit(GROVE_CHANGED, {});
  io.to(collaboratorsRoom(ownerId)).emit(GROVE_CHANGED, {});
};

export { PROJECT_PEOPLE_CHANGED };

export const notifyPeopleChanged = (io: SocketLike) => (ownerId: string): void => {
  io.to(userRoom(ownerId)).emit(PROJECT_PEOPLE_CHANGED, {});
};

export const CONVERSATION_MESSAGE = 'conversation-message';
export const CONVERSATION_NOTICE = 'conversation-notice';

const toConversation = (channel: string) => (io: SocketLike) => (ownerId: string, conversationId: string, projectId?: string): void => {
  io.to(userRoom(ownerId)).emit(channel, { conversationId });
  if (projectId) io.to(projectRoom(projectId)).emit(channel, { conversationId });
};

export const notifyConversationMessage = toConversation(CONVERSATION_MESSAGE);
export const notifyConversationNotice = toConversation(CONVERSATION_NOTICE);

export const notifyProjectDeletion = (io: SocketLike) => (ownerId: string, event: ProjectDeletionEvent): void => {
  io.to(userRoom(ownerId)).emit(PROJECT_DELETION, event);
  io.to(projectRoom(event.projectId)).emit(PROJECT_DELETION, event);
};

export const notifyTurnLog =(io: SocketLike) => (entry: TurnLogEntry): void => {
  const { ownerId, ...rest } = entry;
  try {
    io.to(userRoom(ownerId)).emit(TURN_LOG_CHANNEL, rest);
  } catch (err) {
    console.warn(`[turn-log] could not tell ${ownerId}'s browsers about turn ${entry.turnId}: ${(err as Error).message}`);
  }
};

export function createTurnLogBus(options: Pick<StreamWorkerOptions, 'io' | 'turnLogs'>): EventBus {
  const bus = createEventBus({ retain: 0 });
  const writer = new TurnLogWriter({ store: options.turnLogs, notify: notifyTurnLog(options.io) });
  bus.subscribe((event: EngineEvent) => writer.accept(event));
  return bus;
}

export type StreamWorkerLike = Pick<Worker, 'run' | 'shutdown' | 'getState'>;

export interface StreamWorkerRun {
  started(worker: StreamWorkerLike): void;
  stopping(): boolean;
  stop(): Promise<void>;
}

export function streamWorkerRun(log: (line: string) => void): StreamWorkerRun {
  let stopping = false;
  let current: { worker: StreamWorkerLike; ended: Promise<void> } | undefined;
  const shutDown = (worker: StreamWorkerLike): void => {
    if (worker.getState() === 'RUNNING') worker.shutdown();
  };
  return {
    started(worker) {
      const ended = worker.run().catch((err: Error) => { log(`[engine] stream worker stopped: ${err.message}`); });
      current = { worker, ended };
      if (stopping) shutDown(worker);
    },
    stopping: () => stopping,
    async stop() {
      stopping = true;
      if (!current) return;
      shutDown(current.worker);
      await current.ended;
    },
  };
}

export async function startStreamWorker(options: StreamWorkerOptions): Promise<Worker> {
  const connection = await connectTemporalWorker('koala-stream-worker', options.connection);

  const bus = createTurnLogBus(options);
  const deletions = new ProjectDeletionNotices({ ...options.deletions, emit: notifyProjectDeletion(options.io) });
  return createWorker({
    connection,
    payloads: { ring: options.connection.keys.payload, blobs: sharedPayloadBlobs() },
    taskQueue: options.taskQueue ?? DEFAULT_STREAM_TASK_QUEUE,
    namespace: options.connection.temporal.namespace,
    activities: createStreamActivities({ ...options.services, bus, groveChanged: notifyGroveChanged(options.io), deletionChanged: (change) => deletions.changed(change) }),
    deletingMarks: givenDeletingMarks(),
  });
}
