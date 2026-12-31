import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { cachedImageForVm, hostFromVm } from '../lib/image-cache.js';
import { auditLogged, SELINUX_DENIALS } from '../lib/release-lab.js';
import { inStepVm, runStep, STEP_REPO, stepVm } from '../lib/root-steps.js';
import { until, waiting } from '../lib/until.js';

const MAIL_IMAGE = (parse(readFileSync(resolve(import.meta.dirname, '../../docker-compose.mail.yml'), 'utf8')) as { services: { mail: { image: string } } }).services.mail.image;
const MAILBOX = '/var/lib/mailbox';
const WATCHED = '/var/lib/koala-watch';
const OPERATOR = 'ann@example.com';

const MAILBOX_SERVER = [
  'import asyncio, itertools, os',
  `box = "${MAILBOX}"`,
  'count = itertools.count(1)',
  'async def serve(reader, writer):',
  '    say = lambda line: writer.write((line + "\\r\\n").encode())',
  '    say("220 mailbox")',
  '    while line := await reader.readline():',
  '        verb = line[:4].upper()',
  '        if verb == b"DATA":',
  '            say("354 go on")',
  '            await writer.drain()',
  '            message = await reader.readuntil(b"\\r\\n.\\r\\n")',
  '            name = f"{box}/{next(count)}"',
  '            open(name + ".next", "wb").write(message)',
  '            os.rename(name + ".next", name + ".eml")',
  '            say("250 kept")',
  '        elif verb == b"QUIT":',
  '            say("221 bye")',
  '            await writer.drain()',
  '            break',
  '        else:',
  '            say("250 ok")',
  '    writer.close()',
  'async def main():',
  '    async with await asyncio.start_server(serve, "127.0.0.1", 2626) as server:',
  '        await server.serve_forever()',
  'asyncio.run(main())',
].join('\n');

describe('root watched for whoever gets in, on AlmaLinux with its real journal, sshd, sudo, firewalld and mail server', () => {
  let vm: DisposableVm;
  const ran = async (command: string): Promise<string> => {
    const said = await inStepVm(vm, command);
    if (said.code !== 0) throw new Error(`${command} ended ${said.code}: ${said.out}`);
    return said.out;
  };
  const check = () => ran('sudo systemctl start koala-watch-check.service');
  const mailed = (what: string) => until(`a mail that says "${what}"`, async () => {
    const found = await inStepVm(vm, `sudo sh -c 'grep -rlF --include=*.eml -- "$1" ${MAILBOX} | head -1 | xargs -r cat' _ ${JSON.stringify(what)}`);
    return found.out.trim() ? found.out : waiting('no mail says so yet');
  }, () => vm.gone());
  const told = async (what: string): Promise<number> => Number((await ran(`sudo sh -c 'cat ${WATCHED}/queue/* ${WATCHED}/sent/* 2>/dev/null | grep -cF -- "$1" || true' _ ${JSON.stringify(what)}`)).trim());

  beforeAll(async () => {
    vm = await stepVm('step-root-watch', { pullsImages: true });
    await ran([
      `sudo sh -c 'printf "MONGO_ROOT_PASSWORD=kept\\nDOMAIN=koala.example\\nAPP_DOMAIN=app.koala.example\\nACME_EMAIL=${OPERATOR}\\n" > ${STEP_REPO}/.env'`,
      `sudo mkdir -p ${STEP_REPO}/apps/backend ${MAILBOX}`,
      `sudo touch ${STEP_REPO}/apps/backend/.env`,
      `sudo sh -c 'printf "/.env\\n/apps/backend/.env\\n/apps/backend/data/\\n" > ${STEP_REPO}/.gitignore'`,
      `sudo git -C ${STEP_REPO} init -q`,
      `sudo git -C ${STEP_REPO} add -A`,
      `sudo git -C ${STEP_REPO} -c user.name=t -c user.email=t@example.com commit -qm release`,
      ...['nowrinkles', 'nowrinkles-workers'].map((unit) => `sudo mkdir -p /etc/systemd/system/${unit}.service.d && printf '[Service]\\nExecStart=\\nExecStart=/usr/bin/sleep infinity\\n' | sudo tee /etc/systemd/system/${unit}.service.d/test.conf >/dev/null`),
      `echo ${Buffer.from(MAILBOX_SERVER).toString('base64')} | base64 -d | sudo tee /usr/local/bin/mailbox.py >/dev/null`,
      'sudo systemd-run --quiet --unit=mailbox python3 /usr/local/bin/mailbox.py',
      `sudo docker run -d --quiet --name nowrinkles-mail --network host -e MAIL_DOMAIN=koala.example -e MAIL_PORT=2525 -e 'MAIL_RELAYHOST=[127.0.0.1]:2626' ${cachedImageForVm(MAIL_IMAGE, hostFromVm())}`,
    ].join(' && '));
  });
  afterAll(async () => { await vm?.destroy(); });

  it('is put there by units.sh, however often it runs, as a user of its own that may do nothing but look', async () => {
    for (const run of [1, 2]) {
      const units = await runStep(vm, 'scripts/root-node/units.sh', { REPO_DIR: STEP_REPO });
      expect(units.code, `run ${run}: ${units.out}`).toBe(0);
      expect(units.out).toContain(`root is watched: ${OPERATOR} is mailed each SSH sign-in`);
    }
    expect((await ran('systemctl is-active koala-watch.service koala-watch-check.timer koala-watch-mail.path')).trim().split('\n')).toEqual(['active', 'active', 'active']);
    expect((await ran('ps -o user:20= -p $(systemctl show koala-watch.service -p MainPID --value)')).trim()).toBe('koala-watch');
    expect((await ran('getent passwd koala-watch')).trim()).toMatch(/:\/usr\/sbin\/nologin$/);
    expect((await ran('id -nG koala-watch')).trim()).toBe('koala-watch');
  });

  it('records root once its backend has started, and mails the operator what root has', async () => {
    await check();
    expect(await told('Root is watched from now on')).toBe(0);
    await ran('sudo systemctl restart nowrinkles.service');
    await check();
    const mail = await mailed('Root is watched from now on');
    expect(mail).toContain(`To: <${OPERATOR}>`);
    expect(mail).toContain('From: Koala <alerts@koala.example>');
    expect(mail).toMatch(/^DKIM-Signature: /m);
    expect(mail).toMatch(/\/home\/almalinux\/\.ssh\/authorized_keys SHA256:/);
    expect(mail).not.toContain('Could not be read');
  });

  it('finds nothing to tell of a root nothing changed on', async () => {
    await check();
    await check();
    expect(await told('Root changed')).toBe(0);
  });

  it('mails each SSH sign-in and each use of sudo, without what sudo was given', async () => {
    await ran('sudo /usr/bin/env MARK=not-for-mail /usr/bin/true');
    expect(await mailed('almalinux signed in to root over SSH from ')).toMatch(/With the \S+ key SHA256:/);
    const mail = await mailed('almalinux used sudo on root to run /usr/bin/env as root');
    expect(mail).not.toContain('not-for-mail');
  });

  it('tells what was planted once each, by name and path alone', async () => {
    await ran([
      'sudo useradd eve',
      'ssh-keygen -q -t ed25519 -N "" -C planted-comment -f /tmp/planted',
      'sudo mkdir -p /home/eve/.ssh',
      'sudo cp /tmp/planted.pub /home/eve/.ssh/authorized_keys',
      'echo "eve ALL=(ALL) NOPASSWD:ALL" | sudo tee /etc/sudoers.d/eve >/dev/null',
      'echo "* * * * * root /bin/true" | sudo tee /etc/cron.d/eve >/dev/null',
      'sudo systemd-run --quiet --unit=planted python3 -m http.server 4444',
      `echo planted | sudo tee -a ${STEP_REPO}/scripts/root-node/lab.sh >/dev/null`,
      'sudo firewall-cmd --quiet --zone=public --add-port=4444/tcp',
      'until ss -Hltn "( sport = :4444 )" | grep -q 4444; do sleep 0.2; done',
    ].join(' && '));
    await check();
    const mail = await mailed('/home/eve/.ssh/authorized_keys');
    const print = (await ran("ssh-keygen -lf /tmp/planted.pub | awk '{print $2}'")).trim();
    expect(mail).toContain('- a new user, eve (uid ');
    expect(mail).toContain(`- a new SSH key in /home/eve/.ssh/authorized_keys: ${print}`);
    expect(mail).toContain('- the sudo rules in /etc/sudoers.d/eve are new');
    expect(mail).toContain('- the scheduled jobs in /etc/cron.d/eve are new');
    expect(mail).toContain('- something new listens on tcp 0.0.0.0:4444 by planted.service (python3)');
    expect(mail).toContain("- the installed release's file scripts/root-node/lab.sh is not as released");
    expect(mail).toMatch(/- the firewall's zone public changed from ".*" to ".*4444\/tcp.*"/);
    expect(mail).not.toContain('planted-comment');
    expect(mail).not.toContain('NOPASSWD');
    expect(mail).not.toContain('AAAA');
    await check();
    expect(await told('a new user, eve')).toBe(1);
    expect(await told('0.0.0.0:4444')).toBe(1);
  });

  it('misses no sign-in while the watch is not running, and tells none twice', async () => {
    await ran('sudo systemctl stop koala-watch.service');
    await ran('sudo /usr/bin/id --user');
    const before = await told('to run /usr/bin/id as root');
    expect(before).toBe(0);
    await ran('sudo systemctl start koala-watch.service');
    await mailed('to run /usr/bin/id as root');
    await ran('sudo systemctl restart koala-watch.service');
    await check();
    expect(await told('to run /usr/bin/id as root')).toBe(1);
  });

  it('keeps what happened while root\'s mail server is down, and mails it once it is back', async () => {
    await ran('sudo docker stop nowrinkles-mail');
    await ran('sudo /usr/bin/uptime');
    await until('the sign-in being kept', async () => (await told('to run /usr/bin/uptime as root')) === 1 ? true : waiting('not kept yet'), () => vm.gone());
    expect((await inStepVm(vm, `sudo grep -lF /usr/bin/uptime -r ${MAILBOX}`)).out.trim()).toBe('');
    await ran('sudo docker start nowrinkles-mail');
    await mailed('to run /usr/bin/uptime as root');
  });

  it('takes what an update of Koala changed as known, but for people, keys and sudo rules', async () => {
    await ran([
      'mkdir -p /tmp/update',
      `printf 'UPDATING=/run/koala-watch/updating\\n. ${STEP_REPO}/scripts/root-node/update.sh\\ntrap update_ends EXIT\\nBINDINGS=/tmp/update/b\\nVERIFY=/tmp/update/v\\nwatch_update_begins\\nprintf "[Service]\\\\nExecStart=/bin/true\\\\n[Install]\\\\nWantedBy=multi-user.target\\\\n" > /etc/systemd/system/released.service\\nsystemctl enable --quiet released.service\\nuseradd mallory\\nsystemctl start koala-watch-check.service\\n' > /tmp/update/update.sh`,
    ].join(' && '));
    expect(await ran('sudo bash /tmp/update/update.sh')).toContain("root's watch has recorded root as this update leaves it");
    await check();
    expect(await told('released.service')).toBe(0);
    expect(await told('a new user, mallory')).toBe(1);
  });

  it('says to root\'s own alerts when it last looked, and what happened last', async () => {
    await until('the journal\'s side of the watch hearing the check', async () => {
      const metrics = await ran('cat /var/lib/koala-backup/metrics/root-watch.json');
      return metrics.includes('"stringValue":"journal"') ? true : waiting('only the check is there');
    }, () => vm.gone());
    const read = JSON.parse(await ran('cat /var/lib/koala-backup/metrics/root-watch.json')) as { resourceMetrics: { scopeMetrics: { metrics: { name: string; gauge: { dataPoints: { attributes?: { value: { stringValue: string } }[] }[] } }[] }[] }[] };
    const metrics = Object.fromEntries(read.resourceMetrics[0]!.scopeMetrics[0]!.metrics.map((metric) => [metric.name, metric.gauge.dataPoints.map((point) => point.attributes?.[0]?.value.stringValue ?? '').sort()]));
    expect(metrics).toEqual({ koala_root_watch_mail_waiting_seconds: [''], koala_root_watch_last_seen_seconds: ['check', 'journal'], koala_root_watch_event_seconds: ['change', 'ssh', 'sudo'] });
  });

  it('is denied nothing by SELinux', async () => {
    expect((await inStepVm(vm, auditLogged('USER_CMD'))).out, 'the audit log is not read at all').toMatch(/type=USER_CMD/);
    expect((await inStepVm(vm, SELINUX_DENIALS)).out).toMatch(/^<no matches>\s*$/);
  });
});
