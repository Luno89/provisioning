import type { Socket } from 'socket.io-client';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { SERVER_CLOSED, tryAgainAfterRefusal } from '@koala/engine-core/socket-again';

export interface LinkAgain {
  to: string;
  say: (line: string) => void;
  stopped: () => boolean;
  again?: Reopening | undefined;
}

export function connectsAgainByItself(socket: Pick<Socket, 'on' | 'connect'>, link: LinkAgain): void {
  const again = link.again ?? reopening();
  const connectAgain = (): void => {
    if (link.stopped()) return;
    link.say(`this machine connects to ${link.to} again in ${again.seconds} s`);
    void again.after().then(() => { if (!link.stopped()) socket.connect(); });
  };
  socket.on('connect', () => { again.reset(); });
  socket.on('disconnect', (reason: string) => { if (reason === SERVER_CLOSED) connectAgain(); });
  socket.on('connect_error', (err: Error) => { if (tryAgainAfterRefusal(err)) connectAgain(); });
}
