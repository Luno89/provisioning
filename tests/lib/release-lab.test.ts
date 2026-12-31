import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bootstrapScript, rehearsedRootFrom, setupCodeFrom, standIn, UPDATE_COPIES, endsWith, failedUpgradeReports, imageTagOf, inFlightRefusal, unsignedRefusal, labDnsmasq, labFirewall, labHostsLine, noted, revisionRunning, selinuxDenials, SELINUX_DENIALS, STAND_IN_REF, temporalCli, UNHOSTABLE_RELEASES, unhostable, upgradedToReady, carriedFrom, CARRIED_FIELDS, platformLogsNamed } from './release-lab.js';

describe('the release lab', () => {
  it('finds every platform piece\'s Terraform log a failure names, once each, so their tails can be read before the VMs go', () => {
    const logs = '/app/apps/backend/data/logs';
    const failure = [
      'the Koala on the machine did not set up: searxng failed: Command failed: npx (exit 1)',
      'Error: Could not retrieve providers for locking',
      `Full output: ${logs}/platform-searxng-1764790000000.log`,
      `qdrant failed: Full output: ${logs}/platform-qdrant-1764790000123.log.`,
      `searxng again: ${logs}/platform-searxng-1764790000000.log`,
      `the app log ${logs}/app-shop-1.log is not a platform piece`,
    ].join('\n');
    expect(platformLogsNamed(failure)).toEqual([`${logs}/platform-searxng-1764790000000.log`, `${logs}/platform-qdrant-1764790000123.log`]);
  });

  it('names an image by the first twelve characters of its commit', () => {
    expect(imageTagOf('1447051c397bba04c018d9521f871571f5124e63')).toBe('1447051c397b');
  });

  it('points the app and mesh names at root in a hosts line', () => {
    expect(labHostsLine('koala.internal', '10.77.0.1')).toBe('10.77.0.1 app.koala.internal mesh.koala.internal');
  });

  it('answers every name under the domain with root from dnsmasq on the lan and loopback only, binding the lan address once it is up, as it is not yet when root boots again', () => {
    expect(labDnsmasq('koala.internal', '10.77.0.1')).toBe('bind-dynamic\nlisten-address=10.77.0.1,127.0.0.1\naddress=/koala.internal/10.77.0.1\n');
  });

  it('opens the lab DNS and root\'s API to the lan alone, through firewalld', () => {
    expect(labFirewall('10.77.0.0/24', 3001)).toEqual([
      'rule family="ipv4" source address="10.77.0.0/24" port port="53" protocol="udp" accept',
      'rule family="ipv4" source address="10.77.0.0/24" port port="53" protocol="tcp" accept',
      'rule family="ipv4" source address="10.77.0.0/24" port port="3001" protocol="tcp" accept',
    ]);
  });

  it('has ausearch read root\'s audit log, not the pipe ssh gives it as its input, on which it finds nothing whatever was denied', () => {
    expect(SELINUX_DENIALS).toBe('sudo ausearch --input-logs -m AVC,USER_AVC,SELINUX_ERR -ts boot');
  });

  it('reads the SELinux denials ausearch found, and none when it found nothing', () => {
    expect(selinuxDenials('<no matches>\n')).toEqual([]);
    const found = [
      '----',
      'time->Mon Nov 30 10:12:01 2026',
      'type=AVC msg=audit(1796040721.123:412): avc:  denied  { write } for  pid=2211 comm="caddy" name="koala-caddy" dev="tmpfs" ino=17 scontext=system_u:system_r:container_t:s0:c1,c2 tcontext=system_u:object_r:var_run_t:s0 tclass=dir permissive=0',
      '----',
      'type=USER_AVC msg=audit(1796040722.5:413): pid=1 uid=0 msg=\'avc:  denied  { status } for auid=n/a uid=0 gid=0 cmdline="" scontext=system_u:system_r:init_t:s0 tcontext=system_u:system_r:init_t:s0 tclass=system permissive=0\'',
      '',
    ].join('\n');
    expect(selinuxDenials(found)).toEqual([
      'caddy denied write on koala-caddy (system_u:object_r:var_run_t:s0, dir) from system_u:system_r:container_t:s0:c1,c2',
      'denied status on system (system_u:system_r:init_t:s0) from system_u:system_r:init_t:s0',
    ]);
  });

  it('keeps a trail of what root reported, without repeats', () => {
    let trail = noted([], { status: 'ready', detail: 'Installed' });
    trail = noted(trail, { status: 'ready', detail: 'Installed' });
    trail = noted(trail, { status: 'installing', detail: 'Upgrading from a to b' });
    trail = noted(trail, { status: 'ready', detail: 'Upgraded to b' });
    expect(trail).toEqual([
      { status: 'ready', detail: 'Installed' },
      { status: 'installing', detail: 'Upgrading from a to b' },
      { status: 'ready', detail: 'Upgraded to b' },
    ]);
  });

  it('knows the reports a failed upgrade ends with', () => {
    const good = noted(noted([{ status: 'ready', detail: 'Installed' }], { status: 'installing', detail: 'Upgrading from a to b' }), { status: 'ready', detail: 'Upgraded to b' });
    expect(endsWith(good, failedUpgradeReports('a', 'b'))).toBe(false);
    expect(failedUpgradeReports('a', 'nothing')).toEqual([
      { status: 'installing', detail: 'Upgrading from a to nothing' },
      { status: 'failed', detail: 'The upgrade to nothing failed, so it was rolled back to a', why: true },
    ]);
    const failed = noted(noted([], { status: 'installing', detail: 'Upgrading from a to nothing' }), { status: 'failed', detail: 'The upgrade to nothing failed, so it was rolled back to a: instance-backend-x: ImagePullBackOff' });
    expect(endsWith(failed, failedUpgradeReports('a', 'nothing'))).toBe(true);
    expect(endsWith([...failed.slice(0, 1), { status: 'failed', detail: 'The upgrade to nothing failed, so it was rolled back to a' }], failedUpgradeReports('a', 'nothing'))).toBe(false);
  });

  it('knows a good upgrade ended ready on what it set up, whether its setup settled before or after the upgrade said done', () => {
    const upgrading = { status: 'installing', detail: 'Upgrading from a to b' };
    const settingUp = { status: 'installing', detail: 'Koala on desk is setting itself up: Monitoring' };
    const before = [{ status: 'ready', detail: 'Running a' }, upgrading, settingUp, { status: 'ready', detail: 'Upgraded to b' }];
    const after = [{ status: 'ready', detail: 'Running a' }, upgrading, { status: 'installing', detail: 'Upgraded to b' }, settingUp, { status: 'ready', detail: 'Ready' }];
    const settledRunning = [{ status: 'ready', detail: 'Running a' }, upgrading, settingUp, { status: 'ready', detail: 'Running b' }];
    expect(upgradedToReady(before, 'a', 'b')).toBe(true);
    expect(upgradedToReady(after, 'a', 'b')).toBe(true);
    expect(upgradedToReady(settledRunning, 'a', 'b')).toBe(true);
    expect(upgradedToReady([upgrading, settingUp], 'a', 'b')).toBe(false);
    expect(upgradedToReady([upgrading, { status: 'failed', detail: 'Koala on desk stopped setting itself up' }, { status: 'ready', detail: 'Ready' }], 'a', 'b')).toBe(false);
    expect(upgradedToReady([upgrading, { status: 'ready', detail: 'Running a' }], 'a', 'b')).toBe(false);
    expect(upgradedToReady([upgrading, { status: 'ready', detail: 'Ready' }], 'a', 'b')).toBe(false);
    expect(upgradedToReady([{ status: 'ready', detail: 'Upgraded to b' }], 'a', 'b')).toBe(false);
    expect(upgradedToReady([{ status: 'installing', detail: 'Upgrading from a to c' }, { status: 'ready', detail: 'Ready' }], 'a', 'b')).toBe(false);
  });

  it('reads what a kept rehearsal carries to its candidate steps, and refuses a file missing any of it, naming what', () => {
    const vm = { name: 'release-root', workDir: '/w/root', port: 2222, k3sApiPort: 6443, username: 'almalinux', monitorPath: '/w/root/monitor.sock' };
    const carried = Object.fromEntries(CARRIED_FIELDS.map((field) => [field, field === 'root' || field === 'instance' ? vm : `${field}-value`]));
    expect(carriedFrom(JSON.stringify(carried))).toEqual(carried);
    const { deploymentId: _gone, ...short } = carried;
    expect(() => carriedFrom(JSON.stringify(short))).toThrow('the kept rehearsal carries no deploymentId, so its candidate steps cannot resume: run it again with --keep from the start');
    expect(() => carriedFrom('not json')).toThrow(/is not what a kept rehearsal writes/);
  });

  it('runs update.sh beside exactly the files the release watch copies for it', () => {
    const watch = readFileSync(new URL('../../scripts/root-node/release-watch.sh', import.meta.url), 'utf8');
    const copied = /^cp (.+) "\$copy\/"$/m.exec(watch)?.[1]?.split(' ').map((file) => file.replace(/^"\$REPO_DIR\/scripts\/root-node\//, '').replace(/"$/, ''));
    expect(copied).toEqual([...UPDATE_COPIES]);
    const update = readFileSync(new URL('../../scripts/root-node/update.sh', import.meta.url), 'utf8');
    for (const name of UPDATE_COPIES.filter((file) => file !== 'update.sh')) expect(update, `update.sh no longer uses ${name}`).toContain(name);
  });

  it('reaches root\'s Temporal with the temporal CLI of Temporal\'s own admin tools, in the server\'s network, as update.sh does, since the server image has no CLI', () => {
    expect(temporalCli('nowrinkles-temporal-1', 'temporalio/admin-tools:1.32.2')).toBe('docker run --rm --network "container:nowrinkles-temporal-1" --entrypoint temporal "temporalio/admin-tools:1.32.2"');
    const script = readFileSync(new URL('../../scripts/root-node/update.sh', import.meta.url), 'utf8');
    expect(script).toContain(temporalCli('${TEMPORAL}', '${TEMPORAL_CLI}'));
    expect(script).not.toMatch(/docker exec "\$TEMPORAL" temporal /);
  });

  it('says what update.sh refuses with', () => {
    expect(inFlightRefusal(1)).toBe('1 workflow(s) are running. Wait, or re-run with --force (costs them one retry attempt).');
    const script = readFileSync(new URL('../../scripts/root-node/update.sh', import.meta.url), 'utf8');
    expect(script).toContain(unsignedRefusal('${REF}', '${SIGNERS}'));
  });

  it('finds the last helm revision that ran a tag', () => {
    const history = [
      { revision: 1, values: { image: { tag: 'a' } } },
      { revision: 2, values: { image: { tag: 'b' } } },
      { revision: 3, values: { image: { tag: 'nothing' } } },
      { revision: 4, values: { image: { tag: 'b' } } },
    ];
    expect(revisionRunning(history, 'a')).toBe(1);
    expect(revisionRunning(history, 'b')).toBe(4);
    expect(revisionRunning(history, 'c')).toBeUndefined();
  });

  it('knows the releases a hardened root cannot run, with why, and the lab tag that stands in for one', () => {
    expect(unhostable('v2026.10.23')?.why).toMatch(/Temporal health check/);
    expect(unhostable('v2026.11.25-2')?.why).toBe('its root scripts install on Ubuntu, and root runs on AlmaLinux 10 from its first install');
    expect(unhostable('v2026.10.29')).toBeUndefined();
    expect(UNHOSTABLE_RELEASES.every((release) => /^v\d{4}\.\d{2}\.\d{2}(-\d+)?$/.test(release.tag) && release.why.length > 0)).toBe(true);
    expect(STAND_IN_REF).toMatch(/^v2099\./);
  });
});

describe('bootstrapping a lab root', () => {
  it('hands bootstrap.sh each setting as typed, a quote in it included, and shows the end of its log when it fails', () => {
    const script = bootstrapScript('http://10.0.2.2:4000', { OIDC_CLIENT_SECRET: "it's" });
    expect(script.split('\n')).toEqual([
      'set -euo pipefail',
      'export K3S_MIRROR=http://10.0.2.2:4000 CERTIFICATES=internal DOMAIN=koala.internal PUBLIC_URL=http://app.koala.internal:3001',
      "export OIDC_CLIENT_SECRET='it'\\''s'",
      'bash /opt/nowrinkles/scripts/root-node/bootstrap.sh > /tmp/bootstrap.log 2>&1 || { tail -60 /tmp/bootstrap.log; exit 1; }',
    ]);
  });

  it('writes what an operator sets beside docker-compose.mail.yml into root\'s compose .env before bootstrap.sh runs, readable by root alone', () => {
    const script = bootstrapScript('http://10.0.2.2:4000', {}, { MAIL_RELAYHOST: '[127.0.0.1]:1025' });
    expect(script.split('\n')).toEqual([
      'set -euo pipefail',
      'export K3S_MIRROR=http://10.0.2.2:4000 CERTIFICATES=internal DOMAIN=koala.internal PUBLIC_URL=http://app.koala.internal:3001',
      '[ -f /opt/nowrinkles/.env ] || install -m 600 /dev/null /opt/nowrinkles/.env',
      "printf '%s\\n' 'MAIL_RELAYHOST=[127.0.0.1]:1025' >> /opt/nowrinkles/.env",
      'bash /opt/nowrinkles/scripts/root-node/bootstrap.sh > /tmp/bootstrap.log 2>&1 || { tail -60 /tmp/bootstrap.log; exit 1; }',
    ]);
  });

  it('gives root\'s backend a setting a suite names through a drop-in for its unit, written before bootstrap.sh makes the unit and reloads systemd', () => {
    const script = bootstrapScript('http://10.0.2.2:4000', {}, {}, { WATCH_UNREACHABLE_MINUTES: '1' });
    expect(script.split('\n')).toEqual([
      'set -euo pipefail',
      'export K3S_MIRROR=http://10.0.2.2:4000 CERTIFICATES=internal DOMAIN=koala.internal PUBLIC_URL=http://app.koala.internal:3001',
      'install -d -m 755 /etc/systemd/system/nowrinkles.service.d',
      "printf '%s\\n' '[Service]' 'Environment=WATCH_UNREACHABLE_MINUTES=1' > /etc/systemd/system/nowrinkles.service.d/suite.conf",
      'bash /opt/nowrinkles/scripts/root-node/bootstrap.sh > /tmp/bootstrap.log 2>&1 || { tail -60 /tmp/bootstrap.log; exit 1; }',
    ]);
  });

  it('refuses a backend setting its unit would not carry as typed', () => {
    for (const value of ['one minute', '%h', 'it\'s', '$HOME', '']) {
      expect(() => bootstrapScript('http://10.0.2.2:4000', {}, {}, { WATCH_UNREACHABLE_MINUTES: value })).toThrow(`WATCH_UNREACHABLE_MINUTES=${JSON.stringify(value)} cannot be given to root's backend unit as typed`);
    }
    expect(() => bootstrapScript('http://10.0.2.2:4000', {}, {}, { 'watch minutes': '1' })).toThrow('"watch minutes" is not a setting\'s name');
  });

  it('refuses a compose setting its .env line would not carry as typed', () => {
    for (const value of ['two words', 'a\nline', '"quoted"', 'it\'s', 'a#b', '$HOME', '']) {
      expect(() => bootstrapScript('http://10.0.2.2:4000', {}, { MAIL_RELAYHOST: value })).toThrow(`MAIL_RELAYHOST=${JSON.stringify(value)} cannot be written into root's compose .env as typed`);
    }
    expect(() => bootstrapScript('http://10.0.2.2:4000', {}, { 'mail relay': 'x' })).toThrow('"mail relay" is not a compose setting\'s name');
  });
});

describe('the root the rehearsal stands in for a release no root can run', () => {
  const recorded = { commit: 'a'.repeat(40), at: '2026-12-04T09:00:00.000Z' };

  it('is the last candidate the rehearsal passed, the way an image is pinned once its test passed', () => {
    expect(standIn(undefined, recorded)).toEqual({ commit: recorded.commit, why: `the last candidate the rehearsal passed, on ${recorded.at}` });
  });

  it('is the commit the person names, over the one recorded', () => {
    expect(standIn('b'.repeat(40), recorded)).toEqual({ commit: 'b'.repeat(40), why: 'named by RELEASE_LIVE_STAND_IN' });
  });

  it('is refused when nothing passed the rehearsal yet and nobody named one, never guessed', () => {
    expect(() => standIn(undefined, undefined)).toThrow('no candidate has passed the rehearsal yet, so no root is known to run: name one with RELEASE_LIVE_STAND_IN=<commit>');
  });

  it('reads the record the rehearsal wrote, and nothing from a file that holds no commit', () => {
    expect(rehearsedRootFrom(JSON.stringify(recorded))).toEqual(recorded);
    expect(rehearsedRootFrom(undefined)).toBeUndefined();
    expect(() => rehearsedRootFrom('{"at":"2026-12-04T09:00:00.000Z"}')).toThrow('the rehearsal\'s record of its last passed candidate names no commit');
  });
});

describe('the setup code a lab root\'s operator is shown', () => {
  it('is read from the end of what bootstrap.sh printed, as its operator reads it', () => {
    const printed = [
      '  2. Point people at https://app.koala.internal',
      '  3. Sign up the first account at http://app.koala.internal:3001 with this setup code in the invite field:',
      `       ${'0a'.repeat(16)}`,
      '  4. Add your machine',
    ].join('\n');
    expect(setupCodeFrom(printed)).toBe('0a'.repeat(16));
  });

  it('is refused when bootstrap.sh printed none, never made up', () => {
    expect(() => setupCodeFrom('Bootstrapping the No Wrinkles root node\n')).toThrow('bootstrap.sh printed no setup code for the first account');
  });
});
