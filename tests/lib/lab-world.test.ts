import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { firstGone, letGoOf, mailboxOf } from './lab-world.js';

const REPO = resolve(import.meta.dirname, '../..');
const compose = (file: string) => readFileSync(join(REPO, file), 'utf8');

describe('the lab root\'s mailbox', () => {
  it('relays root\'s mail server to the port Mailpit publishes, which it reaches on the host\'s loopback, and reads Mailpit\'s API there', () => {
    expect(mailboxOf(compose('docker-compose.mailpit.yml'), compose('docker-compose.mail.yml'))).toEqual({ relayhost: '[127.0.0.1]:1025', api: { address: '127.0.0.1', port: 8025 } });
  });

  it('follows Mailpit to whatever host port it is published on', () => {
    const mailpit = 'services:\n  mailpit:\n    ports:\n      - "127.0.0.1:2025:1025"\n      - "127.0.0.1:9025:8025"\n';
    expect(mailboxOf(mailpit, compose('docker-compose.mail.yml'))).toEqual({ relayhost: '[127.0.0.1]:2025', api: { address: '127.0.0.1', port: 9025 } });
  });

  it('refuses a mail server off the host\'s network, which would not reach a port published on the host\'s loopback', () => {
    const mail = 'services:\n  mail:\n    image: x\n';
    expect(() => mailboxOf(compose('docker-compose.mailpit.yml'), mail)).toThrow('the mail server is not on the host\'s network, so it does not reach Mailpit at 127.0.0.1:1025');
  });

  it('refuses a Mailpit that publishes no SMTP or no API port', () => {
    const mailpit = 'services:\n  mailpit:\n    ports:\n      - "127.0.0.1:8025:8025"\n';
    expect(() => mailboxOf(mailpit, compose('docker-compose.mail.yml'))).toThrow('docker-compose.mailpit.yml publishes no host port for Mailpit\'s 1025');
  });
});

const vm = (reason?: string) => ({ gone: async () => reason });

describe('a lab world\'s wait ending when one of its VMs is gone', () => {
  it('says why the first VM that is gone went, and nothing while every one runs', async () => {
    expect(await firstGone([vm(), vm()])).toBeUndefined();
    expect(await firstGone([vm(), vm('the machine VM exited (code 1)'), vm('the root VM exited')])).toBe('the machine VM exited (code 1)');
    expect(await firstGone([])).toBeUndefined();
  });
});

describe('a VM a lab world lets go of before it ends', () => {
  it('is stopped and no longer watched, so its going ends no wait, while the others still are', async () => {
    const destroyed: string[] = [];
    const dead = (name: string) => ({ name, gone: async () => (destroyed.includes(name) ? `${name} exited` : undefined), destroy: async () => { destroyed.push(name); } });
    const owners = dead('owner\'s machine');
    const root = dead('root');
    const vms = [root, owners];
    await letGoOf(vms)(owners);
    expect(destroyed).toEqual(['owner\'s machine']);
    expect(vms).toEqual([root]);
    expect(await firstGone(vms)).toBeUndefined();
    await root.destroy();
    expect(await firstGone(vms)).toBe('root exited');
  });
});
