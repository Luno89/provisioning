import { Hopeless, untilFound, waiting, type Found, type Waiting } from '@koala/provision';
import { urlsHidden } from './shown-url.js';

export { Hopeless, waiting };

export const until = <T extends Found>(what: string, look: () => Promise<T | Waiting>, ended?: () => Promise<string | undefined | false | void>, also?: () => string): Promise<T> =>
  untilFound(what, look, ended, { say: (waited, last) => { console.log(urlsHidden(`    still waiting for ${waited}${last ? ` (${last})` : ''}${also ? `; ${also()}` : ''}`)); } });
