import type { Worker } from '@temporalio/worker';
import { ignore } from '@koala/engine-core/failures';
import { createWorker } from '@koala/engine-core/temporal';
import { createEventBus, type EngineEvent, type EventBus } from '@koala/agent-engine';
import { createStreamActivities, type StreamServices } from './activities.js';
import { DEFAULT_STREAM_TASK_QUEUE } from './contracts.js';
import { sharedPayloadBlobs } from '../../platform/lib/db-interface.js';
import { collaboratingOn, type PlatformKeys, type Principal } from '../../platform/index.js';
import { connectTemporalWorker } from '../../platform/lib/temporal-connection.js';
import type { TemporalPlace } from '@koala/engine-core/temporal-dial';
import { givenDeletingMarks } from '../../platform/lib/temporal-client.js';
import { PROJECT_PEOPLE_CHANGED } from '../../instances/index.js';
import { TurnLogWriter, type TurnLogEntry, type TurnPlace } from '../../engine/index.js';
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
  turnLogs: { appendTurnLog(entry: TurnLogEntry): Promise<void>; lastTurnLogSeq(turnId: string): Promise<number>; turnPlace(turnId: string): Promise<TurnPlace | undefined> };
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

export const roomsOf = (principal: Principal, instanceOwnerId: string | undefined): string[] => {
  const projects = collaboratingOn(principal);
  return [
    userRoom(principal.id),
    ...projects.map(projectRoom),
    ...(projects.length > 0 && instanceOwnerId ? [collaboratorsRoom(instanceOwnerId)] : []),
  ];
};

export const peopleChangedAtRoot = (io: SocketLike, tellInstance: (instanceId: string, event: string, said: { people: readonly string[] }) => void) => (change: { instanceId: string; projectId?: string | undefined; app?: string | undefined; people: readonly string[] }): void => {
  tellInstance(change.instanceId, PROJECT_PEOPLE_CHANGED, { people: change.people });
  for (const person of change.people) io.to(userRoom(person)).emit(PROJECT_PEOPLE_CHANGED, {});
};

export const CONVERSATION_MESSAGE = 'conversation-message';
export const CONVERSATION_NOTICE = 'conversation-notice';

const toConversation = (channel: string) => (io: SocketLike) => (ownerId: string, conversationId: string, projectId?: string): void => {
  io.to(userRoom(ownerId)).emit(channel, { conversationId });
  if (projectId) io.to(projectRoom(projectId)).emit(channel, { conversationId });
};

export const notifyConversationMessage = toConversation(CONVERSATION_MESSAGE);
export const notifyConversationNotice = toConversation(CONVERSATION_NOTICE);
export const MESSAGE_CHANGED = 'message-changed';
export const notifyMessageChanged = toConversation(MESSAGE_CHANGED);

export const notifyProjectDeletion = (io: SocketLike) => (ownerId: string, event: ProjectDeletionEvent): void => {
  io.to(userRoom(ownerId)).emit(PROJECT_DELETION, event);
  io.to(projectRoom(event.projectId)).emit(PROJECT_DELETION, event);
};

const WRITTEN_FIRST = 'the entry is in the turn\'s log before any browser hears of it, and a browser that missed it reads the log when it opens the turn';

const endsTurn =(entry: TurnLogEntry): boolean =>
  entry.events.some((event) => event.runId === entry.turnId && (event.type === 'run.finished' || event.type === 'interrupted'));

export const notifyTurnLog = (io: SocketLike, places: (turnId: string) => Promise<TurnPlace | undefined>) => {
  const projects = new Map<string, Promise<string | undefined>>();
  const tell = (room: string, rest: Omit<TurnLogEntry, 'ownerId'>): void => {
    try {
      io.to(room).emit(TURN_LOG_CHANNEL, rest);
    } catch (err) {
      ignore(WRITTEN_FIRST)(err);
    }
  };
  return async (entry: TurnLogEntry): Promise<void> => {
    const { ownerId, ...rest } = entry;
    tell(userRoom(ownerId), rest);
    const project = projects.get(entry.turnId) ?? places(entry.turnId).then((place) => place?.projectId, ignore(WRITTEN_FIRST));
    projects.set(entry.turnId, project);
    if (endsTurn(entry)) projects.delete(entry.turnId);
    const projectId = await project;
    if (projectId) tell(projectRoom(projectId), rest);
  };
};

export function createTurnLogBus(options: Pick<StreamWorkerOptions, 'io' | 'turnLogs'>): EventBus {
  const bus = createEventBus({ retain: 0 });
  const notify = notifyTurnLog(options.io, (turnId) => options.turnLogs.turnPlace(turnId));
  const writer = new TurnLogWriter({ store: options.turnLogs, notify: (entry) => { void notify(entry); } });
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
