import { writeFileSync } from 'node:fs';

writeFileSync(process.env.FIXTURE_GROUP_IN, process.env.KOALA_TEST_GROUP ?? '');
