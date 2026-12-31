import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { rootServicesAt, rootServicesIn, rootServiceSteps } from '../../apps/backend/src/platform/wiring/root-services.js';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { tunnelTo, type Tunnel } from '../lib/lab-root.js';
import { SELINUX_DENIALS } from '../lib/release-lab.js';
import { inStepVm, runStep, stepVm, stepVmCommands, STEP_REPO } from '../lib/root-steps.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const COMPOSE = 'docker-compose.mongo.yml';
const START = 'charts/instance/files/mongo-start.sh';

const RELOADED_WHILE_BUSY = `
import socket, struct, subprocess
asked = b'\\x10hello\\x00' + struct.pack('<i', 1) + b'\\x02$db\\x00' + struct.pack('<i', 6) + b'admin\\x00'
document = struct.pack('<i', len(asked) + 5) + asked + b'\\x00'
message = struct.pack('<iiiiIB', 21 + len(document), 1, 0, 2013, 0, 0) + document
held = []
for _ in range(100):
    connection = socket.create_connection(('127.0.0.1', 27017))
    connection.sendall(message)
    assert connection.recv(4096), 'Mongo closed a connection it was asked on'
    held.append(connection)
subprocess.run(['firewall-cmd', '--reload'], check=True)
print(len(held), 'held')
`;

describe('root\'s Mongo on AlmaLinux', () => {
  let vm: DisposableVm;
  let tunnel: Tunnel;

  const mongoAnswering = async (): Promise<void> => {
    const services = rootServicesAt({ ...rootServicesIn(STEP_REPO), mongo: { files: [`${STEP_REPO}/${COMPOSE}`], address: `127.0.0.1:${tunnel.port}` } }, ['docker', 'compose'], () => 'unused');
    await runSteps(rootServiceSteps(services, ['mongo']), { commands: stepVmCommands(vm) }, memoryReporter());
  };

  const mongoContainer = async (): Promise<string> => (await inStepVm(vm, `sudo docker ps -aq --filter label=com.docker.compose.service=mongodb`)).out.trim();

  beforeAll(async () => {
    vm = await stepVm('step-mongo', { pullsImages: true });
    const hardened = await runStep(vm, 'scripts/root-node/harden-host.sh', { LAB: '1' }, ['--fresh']);
    if (hardened.code !== 0) throw new Error(`root's hardening, which bootstrap.sh runs before Mongo, did not apply:\n${hardened.out}`);
    const placed = await inStepVm(vm, `sudo install -D -m 644 /dev/stdin ${STEP_REPO}/${START} && echo MONGO_ROOT_PASSWORD=step-mongo | sudo tee ${STEP_REPO}/.env >/dev/null`, readFileSync(resolve(CHECKOUT, START)));
    if (placed.code !== 0) throw new Error(`Mongo's start script could not be put on ${vm.state.name}: ${placed.out}`);
    const composed = await inStepVm(vm, `sudo install -m 644 /dev/stdin ${STEP_REPO}/${COMPOSE}`, readFileSync(resolve(CHECKOUT, COMPOSE)));
    if (composed.code !== 0) throw new Error(`Mongo's compose file could not be put on ${vm.state.name}: ${composed.out}`);
    tunnel = await tunnelTo(vm, '127.0.0.1', 27017);
    await mongoAnswering();
  });
  afterAll(async () => {
    tunnel?.close();
    await vm?.destroy();
  });

  it('answers confined by SELinux and as a user of its own, denied nothing on its first start', async () => {
    const container = await mongoContainer();
    expect((await inStepVm(vm, `sudo docker inspect -f '{{.ProcessLabel}}' ${container}`)).out).toMatch(/:container_t:/);
    expect((await inStepVm(vm, `sudo docker exec ${container} stat -c %U /proc/1`)).out.trim()).toBe('mongodb');
    expect((await inStepVm(vm, SELINUX_DENIALS)).out).toMatch(/<no matches>/);
  });

  it('answers again, denied nothing, when its container starts again, as on every reboot of root', async () => {
    const restarted = await inStepVm(vm, `sudo docker restart ${await mongoContainer()}`);
    expect(restarted.code, restarted.out).toBe(0);
    await mongoAnswering();
    expect((await inStepVm(vm, SELINUX_DENIALS)).out).toMatch(/<no matches>/);
  });

  it('leaves root\'s firewall denied nothing when it is loaded again while Koala holds a full pool of connections to it', async () => {
    const reloaded = await inStepVm(vm, 'sudo python3 -', Buffer.from(RELOADED_WHILE_BUSY));
    expect(reloaded.out).toMatch(/^100 held$/m);
    expect((await inStepVm(vm, SELINUX_DENIALS)).out).toMatch(/<no matches>/);
  });
});
