import type { Server as SocketServer } from 'socket.io';
import { DEPENDENCY_CHANGED, type DependencyChanged } from '@koala/engine-core/socket-again';
import { allowed } from '../lib/permissions.js';
import { principalOfSocket } from '../middleware/socket-sign-in.js';
import type { DependencyStates } from '../services/DependencyStates.js';

export const DEPENDENCY_STATES_ROOM = 'dependency-states';

export function socketsHearDependencies(io: SocketServer, states: Pick<DependencyStates, 'onChange'>): () => void {
  io.on('connection', (socket) => {
    const principal = principalOfSocket(socket);
    if (principal && allowed(principal, 'hear', { kind: 'dependency-states' })) void socket.join(DEPENDENCY_STATES_ROOM);
  });
  return states.onChange((dependency, state) => {
    const changed: DependencyChanged = { dependency, state: state.state };
    io.to(DEPENDENCY_STATES_ROOM).emit(DEPENDENCY_CHANGED, changed);
  });
}
