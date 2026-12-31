import type { Worker } from '@temporalio/worker';
import { ignore } from '@koala/engine-core/failures';
import { createWorker } from '@koala/engine-core/temporal';
import { createEventBus, type EngineEvent, type EventBus } from '@koala/agent-engine';
import { createStreamActivities, type StreamServices } from './activities.js';
import { DEFAULT_STREAM_TASK_QUEUE } from './contracts.js';
import { sharedPayloadBlobs } from '../../platform/lib/db-interface.js';
import { allowed, collaboratingOn, principalOfSocket, PROJECT_ASKS, projectResource, type PlatformKeys, type Principal } from '../../platform/index.js';
import { connectTemporalWorker } from '../../platform/lib/temporal-connection.js';
import type { TemporalPlace } from '@koala/engine-core/temporal-dial';
import { givenDeletingMarks } from '../../platform/lib/temporal-client.js';
import { PROJECT_PEOPLE_CHANGED } from '../../instances/index.js';
import { TurnLogWriter, type ConversationProject, type RunGrant, type TurnLogEntry, type TurnPlace } from '../../engine/index.js';
import { seesBuilds } from '../../engine/lib/conversations.js';
import { callTellsOfBuilds } from '../../engine/lib/tool-access.js';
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
  turnLogs: { appendTurnLog(entry: TurnLogEntry): Promise<void>; lastTurnLogSeq(turnId: string): Promise<number>; turnPlace(turnId: string): Promise<TurnPlace | undefined>; turnAboutBuilds(turnId: string): Promise<boolean>; markTurnAboutBuilds(turnId: string): Promise<void>; getRunGrantOfRun(runId: string): Promise<Pick<RunGrant, 'principal'> | undefined> };
  projects: () => Promise<readonly ConversationProject[]>;
  tellWhoSeesBuilds: TellWhoSeesBuilds;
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
export const READ_CHANGED = 'read-changed';
export const notifyRoomRead = (io: SocketLike) => (personId: string, conversationId: string, projectId?: string): void => {
  io.to(userRoom(personId)).emit(READ_CHANGED, { conversationId, ...(projectId ? { projectId } : {}) });
};

export const KEPT_CHANGED = 'kept-changed';
export const notifyKeptChanged = (io: SocketLike) => (ownerId: string, projectId: string): void => {
  io.to(userRoom(ownerId)).emit(KEPT_CHANGED, { projectId });
  io.to(projectRoom(projectId)).emit(KEPT_CHANGED, { projectId });
};

export const notifyProjectDeletion =(io: SocketLike) => (ownerId: string, event: ProjectDeletionEvent): void => {
  io.to(userRoom(ownerId)).emit(PROJECT_DELETION, event);
  io.to(projectRoom(event.projectId)).emit(PROJECT_DELETION, event);
};

const WRITTEN_FIRST = 'the entry is in the turn\'s log before any browser hears of it, and a browser that missed it reads the log when it opens the turn';

const endsTurn =(entry: TurnLogEntry): boolean =>
  entry.events.some((event) => event.runId === entry.turnId && (event.type === 'run.finished' || event.type === 'interrupted'));

export interface RoomSockets {
  in(room: string): { fetchSockets(): Promise<{ data: unknown; emit(event: string, ...args: unknown[]): unknown }[]> };
}

export type TellWhoSeesBuilds = (projectId: string, channel: string, said: unknown) => Promise<void>;

export const toWhoSeesBuilds = (io: RoomSockets, projects: () => Promise<readonly ConversationProject[]>): TellWhoSeesBuilds => async (projectId, channel, said) => {
  const sockets = await io.in(projectRoom(projectId)).fetchSockets();
  if (sockets.length === 0) return;
  const project = (await projects()).find((held) => held.id === projectId);
  if (!project) return;
  for (const socket of sockets) {
    const principal = principalOfSocket(socket);
    if (principal && allowed(principal, PROJECT_ASKS.readBuilds, projectResource(project))) socket.emit(channel, said);
  }
};

interface FollowedTurn {
  place: Promise<TurnPlace | undefined>;
  aboutBuilds: boolean;
  told: Promise<void>;
}

export const notifyTurnLog = (io: SocketLike, places: (turnId: string) => Promise<TurnPlace | undefined>, builds: { aboutBuilds(turnId: string): Promise<boolean>; tell: TellWhoSeesBuilds }) => {
  const turns = new Map<string, FollowedTurn>();
  const tell = (room: string, channel: string, said: unknown): void => {
    try {
      io.to(room).emit(channel, said);
    } catch (err) {
      ignore(WRITTEN_FIRST)(err);
    }
  };
  const tellProject = async (turn: FollowedTurn, rest: Omit<TurnLogEntry, 'ownerId'>): Promise<void> => {
    const place = await turn.place;
    if (!place?.projectId) return;
    if (!turn.aboutBuilds && (await builds.aboutBuilds(rest.turnId))) {
      turn.aboutBuilds = true;
      if (place.conversationId) tell(projectRoom(place.projectId), CONVERSATION_MESSAGE, { conversationId: place.conversationId });
    }
    if (turn.aboutBuilds) await builds.tell(place.projectId, TURN_LOG_CHANNEL, rest);
    else tell(projectRoom(place.projectId), TURN_LOG_CHANNEL, rest);
  };
  return (entry: TurnLogEntry): Promise<void> => {
    const { ownerId, ...rest } = entry;
    tell(userRoom(ownerId), TURN_LOG_CHANNEL, rest);
    const turn = turns.get(entry.turnId) ?? { place: places(entry.turnId).catch(ignore(WRITTEN_FIRST)), aboutBuilds: false, told: Promise.resolve() };
    turns.set(entry.turnId, turn);
    if (endsTurn(entry)) turns.delete(entry.turnId);
    turn.told = turn.told.then(() => tellProject(turn, rest)).catch(ignore(WRITTEN_FIRST));
    return turn.told;
  };
};

export function createTurnLogBus(options: Pick<StreamWorkerOptions, 'io' | 'turnLogs' | 'projects' | 'tellWhoSeesBuilds'>): EventBus {
  const { turnLogs } = options;
  const bus = createEventBus({ retain: 0 });
  const notify = notifyTurnLog(options.io, (turnId) => turnLogs.turnPlace(turnId), { aboutBuilds: (turnId) => turnLogs.turnAboutBuilds(turnId), tell: options.tellWhoSeesBuilds });
  const markedIfItTellsOfBuilds = async ({ turnId, events }: TurnLogEntry): Promise<void> => {
    if (!events.some((event) => event.type === 'tool.called' && callTellsOfBuilds(event))) return;
    const [grant, place, projects] = await Promise.all([turnLogs.getRunGrantOfRun(turnId), turnLogs.turnPlace(turnId), options.projects()]);
    if (grant && place && seesBuilds(grant.principal, place, projects)) await turnLogs.markTurnAboutBuilds(turnId);
  };
  const store = {
    lastTurnLogSeq: (turnId: string) => turnLogs.lastTurnLogSeq(turnId),
    appendTurnLog: async (entry: TurnLogEntry) => {
      await markedIfItTellsOfBuilds(entry);
      await turnLogs.appendTurnLog(entry);
    },
  };
  const writer = new TurnLogWriter({ store, notify: (entry) => { void notify(entry); } });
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
