import { readFileSync } from 'node:fs';
import { servedScript } from '../lib/oidc.js';

const LOGOUT_PATH = 'apps/backend/assets/logout.js';

export const LOGOUT_SCRIPT = servedScript(readFileSync(new URL(`../../../../../${LOGOUT_PATH}`, import.meta.url), 'utf8'), LOGOUT_PATH);
