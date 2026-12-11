import { appendFileSync } from 'node:fs';

appendFileSync(process.env.FIXTURE_STARTED_IN, `${process.pid}\n`);
setInterval(() => undefined, 1 << 30);
