import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localCommands, removeSteps, runSteps, type Step } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { k3s, K3S_IN_RAM, k3sKubeconfig, testK3sPlace, type K3sPlace } from '@koala/environments/testing';
import { k3sEnding, watchK3sEnd } from './k3s-ending.js';

const MIB = 1024 ** 2;
const KUBELET = '/var/lib/kubelet';
const commands = localCommands(process.env);
const ctx = { commands };

let place: K3sPlace;
let step: Step<typeof ctx> | undefined;
let watch: { stop(): void } | undefined;

beforeAll(async () => {
  place = await testK3sPlace(join(mkdtempSync(join(tmpdir(), 'koala-k3s-outgrown-')), 'k3s'));
  step = k3s.step(place);
  await runSteps([step], ctx, memoryReporter());
  watch = watchK3sEnd(place, await k3sKubeconfig(place, commands));
});

afterAll(async () => {
  watch?.stop();
  if (step) await removeSteps([step], ctx, memoryReporter());
});

describe('the end of a layer\'s k3s, whose storage is in RAM', () => {
  it('is published the moment its node runs short of room, naming each folder it keeps in RAM with what it holds of its size', async () => {
    const kubelet = K3S_IN_RAM.find(({ path }) => path === KUBELET)!;
    const heard = new Promise<string>((resolve) => { k3sEnding(place)({ change: () => undefined, broke: resolve }); });
    const filling = Math.floor((kubelet.bytes * 0.98) / MIB);
    await commands.run({ command: 'docker', args: ['exec', place.name, 'sh', '-c', `head -c ${filling}m /dev/zero > ${KUBELET}/filled`] }, { line: () => undefined });
    const why = await heard;
    expect(why).toMatch(new RegExp(`^k3s's node in ${place.name} is short of room in RAM: `));
    for (const { path, bytes } of K3S_IN_RAM) expect(why).toMatch(new RegExp(`${path} holds \\d+ of its ${bytes / MIB} MiB`));
  });
});
