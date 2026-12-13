import { markFailing } from './lib/failure-evidence.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type DisposableVm } from './lib/disposable-vm.js';
import { inVm, sh } from './lib/lab-root.js';
import { holdsForNext, worldA, type WorldA } from './lib/world-a.js';
import { ROOT_REPO } from './lib/release-lab.js';
import { until, waiting } from './lib/until.js';
import { liveSteps, StepsFailed } from './lib/live-steps.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const TELEMETRY = readFileSync(join(REPO, 'scripts/root-node/root-telemetry.sh'), 'utf8');
const assigned = (name: string): string => new RegExp(`^${name}=(.*)$`, 'm').exec(TELEMETRY)![1]!;
const CONTEXT = assigned('CONTEXT');
const MONGO_USER = assigned('MONGO_USER');
const POSTGRES_ROLE = assigned('POSTGRES_ROLE');
const COMPOSE_ENV = `${ROOT_REPO}/.env`;
const METRICS_DIR = '/var/lib/koala-backup/metrics';
const HOST_COLLECTOR = 'nowrinkles-otel';
const MAIL = 'nowrinkles-mail';
const KUBECTL = `sudo ${ROOT_REPO}/bin/kubectl --context ${CONTEXT}`;
const SERVICES = ['caddy', 'mongo', 'postgres', 'temporal', 'headscale', 'registry', 'mail'];

const step = (message: string) => console.log(`\n▶ ${message}`);
const note = (message: string) => console.log(`  ${message}`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const containerOf = (service: string) => `$(docker ps -a --filter label=com.docker.compose.service=${service} --format '{{.Names}}' | head -1)`;
const secretOf = (key: string) => `$(grep '^${key}=' ${COMPOSE_ENV} | tail -n1 | cut -d= -f2-)`;

let world: WorldA | undefined;
const vms = (): readonly DisposableVm[] => world?.vms ?? [];

const valueOf = (text: string, name: string, labels: Record<string, string>): number | undefined => {
  for (const line of text.split('\n')) {
    const found = /^([a-zA-Z_:][a-zA-Z0-9_:]*)\{(.*)\} (\S+)$/.exec(line);
    if (!found || found[1] !== name) continue;
    if (Object.entries(labels).every(([key, value]) => found[2]!.includes(`${key}="${value}"`))) return Number(found[3]);
  }
  return undefined;
};

async function main(): Promise<void> {
  world = await worldA('root-metrics-live', REPO, step);
  const { root, gone, asOwner } = world;
  const vm = root.vm;
  const asRoot = (script: string) => sh(vm, 'sudo bash -s', false, `set -euo pipefail\n${script}\n`);
  const series = () => sh(vm, `${KUBECTL} get --raw /api/v1/namespaces/monitoring/services/otel-collector:8889/proxy/metrics`);
  const collectorsDown = async (): Promise<string | undefined> => {
    const ended = await gone();
    if (ended) return ended;
    const running = (await inVm(vm, `sudo docker inspect -f '{{.State.Running}}' ${HOST_COLLECTOR}`)).out.trim();
    return running === 'true' ? undefined : `root's host collector ${HOST_COLLECTOR} is not running (${running})`;
  };
  const seen = (name: string, labels: Record<string, string>, wanted?: number) => until(`${name}${JSON.stringify(labels)}${wanted === undefined ? '' : ` = ${wanted}`}`, async () => {
    const value = valueOf(await series(), name, labels);
    if (value === undefined) return waiting('the series is not in the cluster\'s collector yet');
    return wanted === undefined || value === wanted ? value : waiting(`the series is ${value}, wanted ${wanted}`);
  }, collectorsDown);
  const bootstrapLog = await sh(vm, 'sudo cat /tmp/bootstrap.log');
  const steps = liveSteps('root-metrics-live', { whenFailed: whatWasThereSaid });

  steps.independent('monitoring-accounts', 'root-telemetry.sh, run by bootstrap.sh, made Mongo\'s and Postgres\'s monitoring accounts, their passwords kept in the compose env and printed nowhere', async () => {
  assert.match(bootstrapLog, new RegExp(`Mongo is read by ${MONGO_USER}, which may only watch it`));
  assert.match(bootstrapLog, new RegExp(`Temporal's Postgres is read by ${POSTGRES_ROLE}, which may only watch it`));
  assert.equal((await sh(vm, `sudo stat -c %a ${COMPOSE_ENV}`)).trim(), '600');
  for (const key of ['MONGO_EXPORTER_PASSWORD', 'POSTGRES_EXPORTER_PASSWORD']) {
    assert.equal((await asRoot(`grep -cE '^${key}=[0-9a-f]{48}$' ${COMPOSE_ENV}`)).trim(), '1', `${key} is not one 48-hex-digit password in the compose env`);
    const printed = await asRoot(`p="${secretOf(key)}"; echo "bootstrap.log=$(grep -cF "$p" /tmp/bootstrap.log || true) journal=$(journalctl --no-pager -q | grep -cF "$p" || true)"`);
    assert.equal(printed.trim(), 'bootstrap.log=0 journal=0', `${key} was printed: ${printed.trim()}`);
  }
  });

  steps.independent('only-watch', 'the monitoring accounts may watch and nothing more', async () => {
  const mongoWrite = await asRoot([
    `p="${secretOf('MONGO_EXPORTER_PASSWORD')}"`,
    `printf '%s\\n' "db.getSiblingDB('admin').auth('${MONGO_USER}', '$p'); print(db.getSiblingDB('admin').serverStatus().ok); db.getSiblingDB('provisioning').things.insertOne({ a: 1 });" \\`,
    `  | docker exec -i ${containerOf('mongodb')} mongosh --quiet 'mongodb://127.0.0.1:27017/admin?directConnection=true' 2>&1 | grep -vF "$p" || true`,
  ].join('\n'));
  assert.match(mongoWrite, /(^|> )1$/m, `${MONGO_USER} could not read serverStatus: ${mongoWrite}`);
  assert.match(mongoWrite, /not authorized/, `${MONGO_USER} could write to Mongo`);
  const asMonitor = (sql: string) => asRoot([
    `p="${secretOf('POSTGRES_EXPORTER_PASSWORD')}"`,
    `printf '%s\\n' ${JSON.stringify(sql)} | docker exec -i -e PGPASSWORD="$p" ${containerOf('postgresql')} psql -h 127.0.0.1 -v ON_ERROR_STOP=1 -U ${POSTGRES_ROLE} -d temporal -tA 2>&1 | grep -vF "$p" || true`,
  ].join('\n'));
  assert.equal((await asMonitor('SELECT count(*) > 0 FROM pg_stat_activity;')).trim(), 't');
  assert.match(await asMonitor('SELECT * FROM executions;'), /permission denied for table executions/);
  assert.match(await asMonitor('CREATE ROLE intruder;'), /permission denied to create role/);
  });

  steps.independent('exporters-loopback', 'the exporters run from docker-compose.exporters.yml, on loopback only', async () => {
  for (const service of ['mongodb-exporter', 'postgres-exporter']) {
    const from = await sh(vm, `sudo docker ps --filter label=com.docker.compose.service=${service} --format '{{.Label "com.docker.compose.project.config_files"}}'`);
    assert.match(from, /docker-compose\.exporters\.yml/, `${service} is not running from docker-compose.exporters.yml: ${from.trim() || 'not running'}`);
  }
  for (const port of [9216, 9187, 5005]) {
    const addresses = (await sh(vm, `ss -ltnH '( sport = :${port} )'`)).split('\n').map((line) => line.split(/\s+/)[3]).filter(Boolean);
    assert.ok(addresses.length > 0 && addresses.every((address) => address!.startsWith('127.0.0.1:')), `port ${port} listens on ${addresses.join(' ') || 'nothing'}`);
  }
  });

  steps.independent('collectors', 'the cluster\'s collector runs in root\'s own cluster, and root\'s host collector, with its real config, sends to it', async () => {
  const clusterIp = (await sh(vm, `${KUBECTL} -n monitoring get svc otel-collector -o 'jsonpath={.spec.clusterIP}'`)).trim();
  assert.match(clusterIp, /^\d+\.\d+\.\d+\.\d+$/, `the cluster's collector has no cluster address: ${clusterIp}`);
  const host = JSON.parse(await sh(vm, `sudo docker inspect ${HOST_COLLECTOR} --format '{{json .}}'`)) as { State: { Running: boolean }; Config: { Env: string[] }; Mounts: Array<{ Source: string; Destination: string }> };
  assert.equal(host.State.Running, true, `${HOST_COLLECTOR} is not running`);
  assert.ok(host.Config.Env.includes(`OTEL_CLUSTER_COLLECTOR=${clusterIp}:4317`), `${HOST_COLLECTOR} does not send to the cluster's collector at ${clusterIp}:4317: ${host.Config.Env.filter((pair) => pair.startsWith('OTEL_')).join(', ')}`);
  assert.ok(host.Mounts.some((mount) => mount.Source === `${ROOT_REPO}/docker/otel/config.yaml` && mount.Destination === '/etc/otelcol/config.yaml'), `${HOST_COLLECTOR} does not run docker/otel/config.yaml`);
  assert.ok(host.Mounts.some((mount) => mount.Source === METRICS_DIR && mount.Destination === '/koala-backup'), `${HOST_COLLECTOR} does not read ${METRICS_DIR}`);
  note(`the host collector sends to ${clusterIp}:4317; its series are read from the collector's prometheus exporter through root's cluster API`);
  });

  steps.independent('up-series', 'every service on root has its up series in the cluster\'s collector, labelled with its service name', async () => {
  for (const service of SERVICES) note(`up{service="${service}"} = ${await seen('up', { service })}`);
  await seen('up', { service: 'mongo', job: 'koala-mongo' }, 1);
  await seen('up', { service: 'postgres', job: 'koala-postgres' }, 1);
  await seen('up', { service: 'registry', instance: '127.0.0.1:5005' }, 1);
  await seen('mongodb_up', { service: 'mongo' }, 1);
  await seen('pg_up', { service: 'postgres' }, 1);
  note('Mongo and Postgres answer their exporters, which read them as their monitoring accounts; the registry serves its own');
  });

  steps.dependent('mail-up-down', 'mail is up while root\'s mail server answers, down once it stops, and up again once it starts', async () => {
  await seen('up', { service: 'mail', job: 'koala-mail' }, 1);
  await sh(vm, `sudo docker stop ${MAIL} >/dev/null`);
  await seen('up', { service: 'mail', job: 'koala-mail' }, 0);
  await sh(vm, `sudo docker start ${MAIL} >/dev/null`);
  await seen('up', { service: 'mail', job: 'koala-mail' }, 1);
  });

  steps.independent('backup-success', 'backup.sh backs root up to a restic repository of its own and records its success, which arrives as koala_root_backup_last_success_seconds and stays', async () => {
  const before = Number((await sh(vm, 'date +%s')).trim());
  const backedUp = await asRoot(`BACKUP_REPOSITORY=/var/lib/koala-backup/root-metrics-live BACKUP_PASSWORD="$(openssl rand -hex 24)" REPO_DIR=${ROOT_REPO} bash ${ROOT_REPO}/scripts/root-node/backup.sh 2>&1`);
  assert.match(backedUp, /backed up to .* snapshot [0-9a-f]{8}/);
  const recorded = JSON.parse(await sh(vm, `cat ${METRICS_DIR}/backup.json`)) as { resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<{ name: string; gauge: { dataPoints: Array<{ asInt: string }> } }> }> }> };
  const at = Number(recorded.resourceMetrics[0]!.scopeMetrics[0]!.metrics.find((metric) => metric.name === 'koala_root_backup_last_success_seconds')!.gauge.dataPoints[0]!.asInt);
  assert.ok(at >= before, `backup.sh recorded ${at}, before it was run at ${before}`);
  await seen('koala_root_backup_last_success_seconds', { job: 'koala-backup' }, at);
  await sleep(70_000);
  assert.equal(valueOf(await series(), 'koala_root_backup_last_success_seconds', { job: 'koala-backup' }), at, 'the backup\'s last success expired from the cluster\'s collector');
  note('still there past the cluster collector\'s one-minute expiry, read again on every poll');
  });

  steps.independent('mongo-down', 'a stopped Mongo shows as down through its exporter', async () => {
  await asRoot(`docker stop ${containerOf('mongodb')} >/dev/null`);
  await seen('mongodb_up', { service: 'mongo' }, 0);
  });

  steps.dependent('put-back', 'root-metrics puts back what it changed: root\'s Mongo started again and up through its exporter, backup test files removed, and world A as the next suite expects', async () => {
  await asRoot(`rm -rf /var/lib/koala-backup/root-metrics-live ${METRICS_DIR}/backup.json`);
  await asRoot(`docker start ${containerOf('mongodb')} >/dev/null`);
  await seen('mongodb_up', { service: 'mongo' }, 1);
  await until('root answering the owner once its Mongo is back', async () => {
    const me = await asOwner('/api/auth/me');
    return me.status === 200 ? true : waiting(`/api/auth/me answered ${me.status}`);
  }, gone);
  await holdsForNext(world!, 'root-metrics-live');
  });

  await steps.run();
  console.log('\nroot metrics live — PASS');
}

async function whatWasThere(): Promise<void> {
  const [rootVm] = vms();
  if (!rootVm) return;
  const looks: Array<[string, string]> = [
    ['root\'s containers', 'sudo docker ps -a --format "{{.Names}}\t{{.Status}}"'],
    ['root\'s host collector', `sudo docker logs --tail 80 ${HOST_COLLECTOR}`],
    ['the exporters', `cd ${ROOT_REPO} && sudo docker compose --env-file ${COMPOSE_ENV} -f docker-compose.exporters.yml logs --tail 40`],
    ['root\'s cluster\'s monitoring', `${KUBECTL} -n monitoring get pods -o wide`],
    ['the cluster\'s collector', `${KUBECTL} -n monitoring logs deploy/otel-collector --tail=80`],
    ['what bootstrap.sh said last', 'sudo tail -n 60 /tmp/bootstrap.log'],
  ];
  for (const [what, command] of looks) {
    const seen = await inVm(rootVm, `bash -lc ${JSON.stringify(`${command} 2>&1 || true`)}`);
    console.error(`\n── ${what} ──\n${seen.out}`);
  }
}

async function whatWasThereSaid(): Promise<void> {
  await whatWasThere().catch((reason: Error) => console.error(`  what root said could not be read: ${reason.message}`));
}

async function teardown(): Promise<void> {
  await world?.teardown();
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.error(`\n${signal}: tearing down`);
    void teardown().finally(() => process.exit(130));
  });
}

main()
  .then(async () => { await teardown(); process.exit(0); })
  .catch(async (err) => {
    console.error(err);
    markFailing();
    if (!(err instanceof StepsFailed)) await whatWasThereSaid();
    if (process.argv.includes('--keep')) {
      for (const vm of vms()) console.error(`kept: ssh -i ${vm.privateKeyPath} -p ${vm.port} ${vm.username}@${vm.host}`);
      return;
    }
    await teardown();
    process.exit(1);
  });
