import { readFileSync } from 'node:fs';
import { readinessVerdict } from '../../apps/backend/src/platform/lib/readiness.js';

const verdict = readinessVerdict(Number(process.argv[2]), readFileSync(0, 'utf8'));
console.log(verdict.state === 'ready' ? 'ready' : verdict.state === 'waiting' ? `waiting ${verdict.on}` : `hopeless ${verdict.reason}`);
