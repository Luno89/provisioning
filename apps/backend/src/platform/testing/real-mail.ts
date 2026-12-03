import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localCommands, waiting, waitUntil } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { REPO } from './root-services-world.js';

declare module 'vitest' {
  export interface ProvidedContext {
    mail: RealMailPlaces;
  }
}

export interface RealMailPlaces {
  domain: string;
  trustedSmtpUrl: string;
  outsideSmtpUrl: string;
  mailboxApi: string;
  dkimTxt: string;
}

export interface RealMail {
  places: RealMailPlaces;
  stop(): Promise<void>;
}

const IMAGE = 'koala/mail:container-test';
const SMTP = 2525;

function pinnedMailpit(): string {
  const pins = JSON.parse(readFileSync(join(REPO, 'dependencies.pins.json'), 'utf8')) as { components: Array<{ kind?: string; name: string; version: string }> };
  const pin = pins.components.find((one) => one.kind === 'image' && one.name === 'axllent/mailpit');
  if (!pin) throw new Error('dependencies.pins.json pins no axllent/mailpit image');
  return `${pin.name}:${pin.version}`;
}

export async function startMail(domain = 'koala.localhost'): Promise<RealMail> {
  const containers = containersOn(localCommands(process.env));
  const run = randomUUID().slice(0, 8);
  const network = `koala-mail-${run}`;
  const outside = `koala-mail-${run}-outside`;
  const pit = `koala-mail-${run}-pit`;
  const mail = `koala-mail-${run}-server`;
  const stop = async (): Promise<void> => {
    await containers.remove(mail);
    await containers.remove(pit);
    await containers.removeNetwork(outside);
    await containers.removeNetwork(network);
  };
  const ended = async (name: string): Promise<string | undefined> => {
    const status = await containers.status(name);
    if (status === undefined) return `the container ${name} is gone`;
    return status.state === 'running' ? undefined : `${name} is ${status.state} (exit code ${status.code}): ${await containers.logs(name, 15)}`;
  };
  try {
    await containers.build(IMAGE, join(REPO, 'docker/mail'));
    const koala = await containers.makeNetwork(network);
    await containers.makeNetwork(outside);
    await containers.run(pit, [...throwawayLabel(), '--network', network, pinnedMailpit()]);
    await containers.run(mail, [...throwawayLabel(), '--network', network, '--network', outside,
      '-e', `MAIL_DOMAIN=${domain}`, '-e', `MAIL_PORT=${SMTP}`, '-e', 'MAIL_LISTEN=all', '-e', `MAIL_TRUSTED=${koala}/32`, '-e', `MAIL_RELAYHOST=[${pit}]:1025`, IMAGE]);
    const mailboxApi = `http://${await containers.addressOn(pit, network)}:8025/api/v1`;
    await waitUntil('the test mailbox', async () => {
      const answer = await fetch(`${mailboxApi}/messages`).catch((err: unknown) => err as Error);
      return answer instanceof Response && answer.ok ? true : waiting(answer instanceof Response ? `it answered ${answer.status}` : answer.message);
    }, () => ended(pit));
    await waitUntil('the mail server', async () => {
      const logs = await containers.logs(mail, 200);
      return logs.includes('daemon started') ? true : waiting(`its last line: ${logs.split('\n').at(-1) ?? 'none'}`);
    }, () => ended(mail));
    return {
      places: {
        domain,
        trustedSmtpUrl: `smtp://${await containers.addressOn(mail, network)}:${SMTP}`,
        outsideSmtpUrl: `smtp://${await containers.addressOn(mail, outside)}:${SMTP}`,
        mailboxApi,
        dkimTxt: await containers.exec(mail, ['cat', '/var/lib/dkim/koala.txt']),
      },
      stop,
    };
  } catch (failure) {
    await stop();
    throw failure;
  }
}
