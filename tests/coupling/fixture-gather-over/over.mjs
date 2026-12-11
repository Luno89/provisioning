import { appendFileSync } from 'node:fs';

appendFileSync(process.env.KOALA_OVER_BUDGET, 'a.test.ts > one: 12 s, past the 1 s budget of a unit test\n');
