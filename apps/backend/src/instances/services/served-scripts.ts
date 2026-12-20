import { readFileSync } from 'node:fs';
import { servedScript } from '../lib/oidc.js';

const LOGOUT_SOURCE = new URL('../../../assets/logout.js', import.meta.url);

export const LOGOUT_SCRIPT = servedScript(readFileSync(LOGOUT_SOURCE, 'utf8'), LOGOUT_SOURCE.href);
