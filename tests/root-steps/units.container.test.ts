import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, STEP_REPO, stepVm } from '../lib/root-steps.js';

const DATA = `${STEP_REPO}/apps/backend/data`;
const TEMPORAL_RUNS_AS = 1000;

const owners = (vm: DisposableVm) => inStepVm(vm, `sudo stat -c '%n %U %u' ${DATA}/temporal-tls ${DATA}/temporal-tls/server.key ${DATA}/temporal-tls/ca.crt ${DATA}/files/kept.txt`)
  .then((ran) => Object.fromEntries(ran.out.trim().split('\n').map((line) => { const [path, user, uid] = line.split(' '); return [path!.slice(DATA.length + 1), { user, uid: Number(uid) }]; })));

describe('the units that run root\'s backend as koala', () => {
  let vm: DisposableVm;
  beforeAll(async () => {
    vm = await stepVm('step-units');
    const made = await inStepVm(vm, [
      `sudo mkdir -p ${DATA}/temporal-tls ${DATA}/files`,
      `printf 'MONGO_ROOT_PASSWORD=kept\\nDOMAIN=koala.example\\nACME_EMAIL=ann@example.com\\n' | sudo tee ${STEP_REPO}/.env >/dev/null`,
      `sudo touch ${STEP_REPO}/apps/backend/.env`,
      `echo key | sudo tee ${DATA}/temporal-tls/server.key >/dev/null`,
      `echo ca | sudo tee ${DATA}/temporal-tls/ca.crt >/dev/null`,
      `sudo chown -R ${TEMPORAL_RUNS_AS}:${TEMPORAL_RUNS_AS} ${DATA}/temporal-tls`,
      `sudo chmod 600 ${DATA}/temporal-tls/server.key`,
      `echo kept | sudo tee ${DATA}/files/kept.txt >/dev/null`,
    ].join(' && '));
    if (made.code !== 0) throw new Error(`the backend's data could not be laid out: ${made.out}`);
  });
  afterAll(async () => { await vm?.destroy(); });

  it('gives koala the backend\'s data and leaves Temporal\'s TLS folder to the user Temporal runs as, however often it runs, so Temporal still starts after root restarts', async () => {
    for (const run of [1, 2]) {
      const ran = await runStep(vm, 'scripts/root-node/units.sh', { REPO_DIR: STEP_REPO });
      expect(ran.code, `run ${run}: ${ran.out}`).toBe(0);
    }
    const seen = await owners(vm);
    expect(seen['files/kept.txt']).toEqual({ user: 'koala', uid: expect.any(Number) as unknown });
    expect(seen['temporal-tls']?.uid).toBe(TEMPORAL_RUNS_AS);
    expect(seen['temporal-tls/server.key']?.uid).toBe(TEMPORAL_RUNS_AS);
    expect(seen['temporal-tls/ca.crt']?.uid).toBe(TEMPORAL_RUNS_AS);
  });
});
