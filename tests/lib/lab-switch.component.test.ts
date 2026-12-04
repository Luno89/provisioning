import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startLabSwitch, type LabSwitch } from './lab-switch.js';
import { until, waiting } from './until.js';

const opened: Array<LabSwitch | net.Socket> = [];
afterEach(async () => {
  for (const each of opened.splice(0)) {
    if (each instanceof net.Socket) each.destroy();
    else await each.close();
  }
});

const vm = async (port: number) => {
  const socket = net.connect(port, '127.0.0.1');
  opened.push(socket);
  const heard: Buffer[] = [];
  socket.on('data', (chunk: Buffer) => { heard.push(chunk); });
  await new Promise<void>((done) => socket.once('connect', () => done()));
  return { socket, heard: () => Buffer.concat(heard) };
};

describe('the lab switch, one network for every VM of a lab', () => {
  it('passes each frame a VM sends to every other VM on it, never back to the one that sent it', async () => {
    const lab = await startLabSwitch();
    opened.push(lab);
    const [root, machine, other] = [await vm(lab.port), await vm(lab.port), await vm(lab.port)];
    await until('the switch holding all three VMs', async () => (lab.connected() === 3 ? true : waiting(`${lab.connected()} connected`)));
    const sent = Buffer.from([0, 0, 0, 4, 9, 8, 7, 6]);
    root.socket.write(sent.subarray(0, 5));
    root.socket.write(sent.subarray(5));
    await until('both other VMs hearing the frame', async () => (machine.heard().equals(sent) && other.heard().equals(sent) ? true : waiting(`the machine heard ${machine.heard().length} bytes, the other ${other.heard().length}`)));
    expect(root.heard().length).toBe(0);
  });
});
