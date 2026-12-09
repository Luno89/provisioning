import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import type {} from '@koala/engine-core/testing/temporal';
import { ownTemporal, TEMPORAL_SERVER_NAME, testTemporalPlace } from './temporal.js';
import { namedSetup } from './setup-step.js';

export default namedSetup('Temporal, the layer\'s own', async (project: TestProject): Promise<() => Promise<void>> => {
  const { temporal, remove } = await ownTemporal(await testTemporalPlace(join(tmpdir(), `temporal-${project.name}`)));
  temporal.onEnded((why) => {
    process.stderr.write(`\n${why}\nThe run ends here, since every test after this would wait on it.\n`);
    void remove().finally(() => process.exit(1));
  });
  project.provide('temporalAddress', temporal.address());
  project.provide('temporalTlsAddress', temporal.tlsAddress());
  project.provide('temporalCa', temporal.caPath());
  project.provide('temporalServerName', TEMPORAL_SERVER_NAME);
  return remove;
});
