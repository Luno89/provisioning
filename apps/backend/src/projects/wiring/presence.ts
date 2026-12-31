import { projectRoom, userRoom, type SocketLike } from '../../engine-host/index.js';
import { ProjectPresence, type ProjectPresenceDeps } from '../services/ProjectPresence.js';

export function wirePresence({ db, io }: { db: ProjectPresenceDeps['db']; io: SocketLike }): ProjectPresence {
  const tell: ProjectPresenceDeps['tell'] = ({ projectId, ownerId }, event, said) => {
    io.to(userRoom(ownerId)).emit(event, said);
    io.to(projectRoom(projectId)).emit(event, said);
  };
  return new ProjectPresence({ db, tell });
}
