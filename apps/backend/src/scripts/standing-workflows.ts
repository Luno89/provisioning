import { fileURLToPath } from 'node:url';
import { STANDING_WORKFLOWS } from '../platform/index.js';

export const standingWorkflowsSaid = (): string => Object.values(STANDING_WORKFLOWS).join('\n');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) console.log(standingWorkflowsSaid());
