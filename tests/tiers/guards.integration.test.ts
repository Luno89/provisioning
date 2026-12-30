import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { here } from '../lib/processes.js';
import { innerRunEnv } from './inner-run.js';
import { RECORD_VARIABLE } from './own-dependencies.js';

const run = (project: string, file: string) =>
  here.run({ command: resolve(import.meta.dirname, '../../node_modules/.bin/vitest'), args: ['run', '--project', project, file], cwd: resolve(import.meta.dirname, 'fixture-guards'), env: innerRunEnv({ KOALA_GATE_FAILURES: '', [RECORD_VARIABLE]: '' }) });

describe('the guard of each layer', () => {
  it('lets a unit test start bash running the pinned bats, which is how a script\'s unit tests run', async () => {
    const ran = await run('unit', 'runs-bats.unit.fixture.ts');
    expect(ran.stdout + ran.stderr).not.toContain('started a process');
    expect(ran.code).toBe(0);
  });

  it('still refuses a unit test that starts bash running anything but the pinned bats', async () => {
    const ran = await run('unit', 'runs-a-script.unit.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('a unit test started a process (spawnSync bash)');
  });

  it('refuses a component test that starts kubectl, sending it to the container layer', async () => {
    const ran = await run('component', 'spawns-kubectl.component.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('it belongs in the container layer: name the file *.container.test.ts');
  });

  it('lets a component test connect to a loopback server of its own', async () => {
    const ran = await run('component', 'own-server.component.fixture.ts');
    expect(ran.stdout + ran.stderr).not.toContain('it belongs in the container layer');
    expect(ran.code).toBe(0);
  });

  it('refuses a component test that connects to a loopback port nothing of its own listens on', async () => {
    const ran = await run('component', 'someone-elses-port.component.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('opened a connection to 127.0.0.1:9');
  });

  it('refuses a container test that starts temporal itself, since only the layer\'s global setup does', async () => {
    const ran = await run('container', 'spawns-temporal.container.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('only the layer\'s global setup starts k3s, k3d, docker or temporal');
  });

  it('refuses a test that starts a dependency itself, naming the file and sending it to the product\'s step', async () => {
    const ran = await run('integration', 'starts-docker-itself.dependency.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('starts-docker-itself.dependency.fixture.ts starts docker run itself; a test starts a dependency only through the product\'s step for it (packages/provision)');
  });

  it('lets a test start a dependency through the product\'s own code', async () => {
    const ran = await run('integration', 'starts-through-product.dependency.fixture.ts');
    expect(ran.stdout + ran.stderr).not.toContain('starts a dependency only through');
    expect(ran.code).toBe(0);
  });

  it('lets a test start a dependency through the product\'s own code while the coupler\'s reach watch wraps the same calls', async () => {
    const ran = await run('integration', 'starts-through-product-watched.dependency.fixture.ts');
    expect(ran.stdout + ran.stderr).not.toContain('starts a dependency only through');
    expect(ran.code).toBe(0);
  });

  it('refuses a test that runs a program of this computer\'s own that can ask for the person\'s password, naming it', async () => {
    const ran = await run('dependency', 'asks-for-password.computer.fixture.ts');
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain('a test runs `sudo --version` on this computer itself (/usr/bin/sudo), which can ask the person at it for their password; it needs a stand-in of its own first on PATH, or a container');
  });

  it('fails the file even when what the test runs takes the refusal and goes on', async () => {
    const ran = await run('dependency', 'asks-for-password-unheard.computer.fixture.ts');
    expect(ran.stdout + ran.stderr).toContain('this file ran on this computer itself what can ask the person at it for their password: `sudo --version`');
    expect(ran.code).toBe(1);
  });

  it('lets a test run its own stand-in for such a program', async () => {
    const ran = await run('dependency', 'own-sudo.computer.fixture.ts');
    expect(ran.stdout + ran.stderr).toContain('1 passed');
    expect(ran.code).toBe(0);
  });

  it('leaves util.promisify(execFile) answering { stdout, stderr } under the guard', async () => {
    const ran = await run('integration', 'promisifies-exec-file.fixture.ts');
    expect(ran.stdout + ran.stderr).toContain('1 passed');
    expect(ran.code).toBe(0);
  });

  it('leaves util.promisify(execFile) answering { stdout, stderr } under a layer\'s guard', async () => {
    const ran = await run('component', 'promisifies-exec-file.fixture.ts');
    expect(ran.stdout + ran.stderr).toContain('1 passed');
    expect(ran.code).toBe(0);
  });

  it.each(['refuses-promisified-exec-file', 'refuses-promisified-exec'])('refuses a test that starts a dependency itself through promisify: %s', async (name) => {
    const ran = await run('integration', `${name}.dependency.fixture.ts`);
    expect(ran.code).toBe(1);
    expect(ran.stdout + ran.stderr).toContain(`${name}.dependency.fixture.ts starts docker run itself; a test starts a dependency only through the product's step for it (packages/provision)`);
  });
});
