import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { ownRunUnlessGiven } from '../own-run.js';

ownRunUnlessGiven(process.env);
const left = spawn('sleep', ['infinity'], { stdio: 'ignore', detached: true, env: process.env });
left.unref();
writeFileSync(process.env.FIXTURE_LEFT_IN!, String(left.pid));
process.exit(1);
