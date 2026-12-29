import { markFailing } from './lib/failure-evidence.js';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { type DisposableVm } from './lib/disposable-vm.js';
import { handOff, sessionFrom, signedInLanding, type Hop } from './lib/handoff.js';
import { inVm, labSide, ownersKoala, sh } from './lib/lab-root.js';
import { labFetch } from './lib/lab-fetch.js';
import { procedureSavePath } from './lib/save-procedure.js';
import { invitedPerson } from './lib/lab-world.js';
import { worldA, type WorldA } from './lib/world-a.js';
import { temporalProbeProblems, temporalProbeScript, type TemporalProbeResult } from './lib/temporal-probe.js';
import { LAB_DOMAIN, ROOT_REPO, ROOT_URL } from './lib/release-lab.js';
import { Hopeless, until, waiting } from './lib/until.js';
import { runEndedBadlyOver } from './lib/dead-states.js';
import { liveSteps, StepsFailed } from './lib/live-steps.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const LEAVING_LAN = '10.77.0.3';

const step = (message: string) => console.log(`\n▶ ${message}`);
const json = <T>(answer: Hop): T => JSON.parse(answer.body) as T;


let world: WorldA | undefined;
const vms = (): readonly DisposableVm[] => world?.vms ?? [];

async function main(): Promise<void> {
  const lab = await worldA('instance-live', REPO, step, { mayDestroyKoala: true });
  world = lab;
  const { k3s, root, asOwner, keep, letGo, gone, stamp: STAMP, atKoala, koala: placed } = lab;
  const NAME = placed.name;
  const KOALA_URL = `https://${NAME}.${LAB_DOMAIN}`;
  const send = labFetch(root.ca);
  const koalaBase = `https://${NAME}.${LAB_DOMAIN}:${root.tlsPort}`;

  const instanceVm = placed.vm;
  const kubectl = (args: string, input?: string) => sh(instanceVm, `sudo k3s kubectl ${args}`, false, input);
  let instanceSession: string | undefined;
  const http = (path: string, init: RequestInit = {}) => {
    if (!instanceSession) throw new Error('the owner was never signed in to their instance, so it cannot be asked anything');
    return send(`${koalaBase}${path}`, { ...init, headers: { 'content-type': 'application/json', Cookie: instanceSession, ...(init.headers ?? {}) } });
  };
  const steps = liveSteps('instance-live', { whenFailed: whatWasThereSaid });

  steps.independent('koala-on-machine', 'the owner\'s Koala, put on a machine of theirs at root: root\'s join installed k3s and helm there, registered the instance and gave it a credential, its agent installed the chart, and the chart\'s setup jobs installed the services it uses', async () => {
  const hostname = (await sh(instanceVm, 'hostname')).trim();
  const listed = json<{ machines: Array<{ id: string; name: string; holdsKoala: boolean }> }>(await asOwner('/api/my-machines'));
  assert.ok(listed.machines.some((machine) => machine.name === hostname && machine.holdsKoala), `My Machines does not list ${hostname} holding the owner's Koala: ${JSON.stringify(listed)}`);
  });

  steps.dependent('sign-in', 'the owner signs in at root and is handed to their instance', async () => {
  const { exchange, location, callback, startCookie } = await handOff(asOwner, atKoala, '/api/identity/go');
  assert.equal(location, `${KOALA_URL}/api/auth/oidc/start`, `root sent the owner to ${location}`);
  assert.ok(startCookie, 'the instance started a sign-in bound to no browser');
  assert.ok(signedInLanding(exchange), `the instance did not sign its owner in: ${exchange.status} ${exchange.body.slice(0, 300)}`);
  const session = sessionFrom(exchange.setCookies) ?? '';
  assert.ok(session, 'the instance set no session');
  assert.equal((await atKoala(callback!, { cookie: startCookie })).status, 400, 'the instance took the same sign-in twice');
  assert.equal((await atKoala(callback!)).status, 400, 'the instance took a sign-in in a browser that did not start it');
  instanceSession = session;
  });

  steps.independent('sandbox-run', 'an agent runs code in a sandbox inside the instance\'s cluster', async () => {
  const body = "return { host: (await import('node:os')).hostname() }";
  const procedure = { schema: 2, id: 'instance-live', version: '1', name: 'Instance live', describe: 'runs code in a sandbox', budget: {}, start: 'provision', cleanup: 'release',
    nodes: [
      { id: 'provision', kind: 'provision-sandbox', settings: {}, position: { x: 0, y: 0 } },
      { id: 'stamp', kind: 'run-code', settings: { body, inputs: [], outputs: [{ name: 'host', type: 'text' }] }, position: { x: 260, y: 0 } },
      { id: 'done', kind: 'finish', settings: { outcome: 'ok' }, position: { x: 520, y: 0 } },
      { id: 'broke', kind: 'finish', settings: { outcome: 'failed' }, position: { x: 520, y: 160 } },
      { id: 'unavailable', kind: 'finish', settings: { outcome: 'failed' }, position: { x: 260, y: 160 } },
      { id: 'release', kind: 'release-sandbox', settings: {}, position: { x: 0, y: 320 } },
      { id: 'cleaned', kind: 'finish', settings: { outcome: 'ok' }, position: { x: 260, y: 320 } }],
    wires: [
      { from: { node: 'provision', socket: 'environment' }, to: { node: 'stamp', socket: 'environment' } },
      { from: { node: 'provision', socket: 'environment' }, to: { node: 'release', socket: 'environment' } },
      { from: { node: 'provision', socket: 'reason' }, to: { node: 'unavailable', socket: 'reason' } },
      { from: { node: 'stamp', socket: 'host' }, to: { node: 'done', socket: 'result' } },
      { from: { node: 'stamp', socket: 'error' }, to: { node: 'broke', socket: 'reason' } }],
    flow: [{ from: 'provision', exit: 'ready', to: 'stamp' }, { from: 'provision', exit: 'unavailable', to: 'unavailable' }, { from: 'stamp', exit: 'ok', to: 'done' }, { from: 'stamp', exit: 'failed', to: 'broke' }, { from: 'release', exit: 'done', to: 'cleaned' }],
    groups: [] };
  const held = await http('/api/procedures/instance-live');
  const saved = await http(procedureSavePath('instance-live', { status: held.status, body: await held.text() }), { method: 'PUT', body: JSON.stringify(procedure) });
  assert.equal(saved.status, 200, `the procedure did not save: ${await saved.text()}`);
  const started = await (await http('/api/engine/runs', { method: 'POST', body: JSON.stringify({ agent: 'executor', message: 'live', procedure: 'instance-live' }) })).json() as { runId: string };
  const traces = await until('the run finishing', async () => {
    const list = (await (await http(`/api/engine/runs/${started.runId}/traces`)).json() as { traces: { node: string; exit?: string; outputs?: { host?: string }; finish?: { outcome: string } }[] }).traces;
    return list.some((trace) => trace.node === 'cleaned') ? list : waiting(`${list.length} traces, last ${list.at(-1)?.node ?? 'none'}`);
  }, async () => (await gone()) ?? runEndedBadlyOver(http, started.runId));
  console.log(`  ${traces.map((trace) => `${trace.node}${trace.exit ? `→${trace.exit}` : ''}`).join(' · ')}`);
  assert.equal(traces.find((trace) => trace.node === 'stamp')?.exit, 'ok', 'the code did not run');
  assert.equal(traces.find((trace) => trace.node === 'done')?.finish?.outcome, 'ok', 'the run did not finish ok');
  assert.equal(traces.find((trace) => trace.node === 'stamp')?.outputs?.host, 'workspace', 'the code did not run in a sandbox pod');
  });

  steps.independent('procedure-versions', 'every save of a procedure is kept: a save from an older version is refused, a save with nothing changed makes no version, a run names exactly the versions it copied though the procedure changed since, and an old version restored is a new one', async () => {
  const id = `versions-${STAMP}`;
  const at = `/api/procedures/${id}`;
  type Saved = { procedure: { name: string; version: string }; contentName: string };
  const called = (name: string) => JSON.stringify({ schema: 2, id, version: '1', name, describe: 'finishes at once', budget: {}, start: 'done', nodes: [{ id: 'done', kind: 'finish', settings: { outcome: 'ok' }, position: { x: 0, y: 0 } }], wires: [], flow: [], groups: [] });
  const answered = async <T>(answer: Response, status: number): Promise<T> => {
    const body = await answer.text();
    assert.equal(answer.status, status, body);
    return JSON.parse(body) as T;
  };
  const first = await answered<Saved>(await http(at, { method: 'PUT', body: called('First') }), 200);
  const { runId } = await answered<{ runId: string }>(await http('/api/engine/runs', { method: 'POST', body: JSON.stringify({ agent: 'executor', message: 'live', procedure: id }) }), 201);
  const second = await answered<Saved>(await http(`${at}?from=${first.contentName}`, { method: 'PUT', body: called('Second') }), 200);
  assert.deepEqual([first.procedure.version, second.procedure.version], ['1', '2']);

  const refused = await answered<{ newest: { number: number }; since: { number: number }[] }>(await http(`${at}?from=${first.contentName}`, { method: 'PUT', body: called('Stale') }), 409);
  assert.deepEqual([refused.newest.number, refused.since.map((version) => version.number)], [2, [2]]);

  const used = await until('the run finishing', async () => {
    const { traces } = await answered<{ traces: { node: string; procedureContentName?: string }[] }>(await http(`/api/engine/runs/${runId}/traces`), 200);
    return traces.find((trace) => trace.node === 'done') ?? waiting(`${traces.length} traces`);
  }, async () => (await gone()) ?? runEndedBadlyOver(http, runId));
  assert.equal(used.procedureContentName, first.contentName, 'the run does not name the version it used');
  const opened = await answered<{ version: { number: number }; contents: { name: string } }>(await http(`${at}/versions/${used.procedureContentName}`), 200);
  assert.deepEqual([opened.version.number, opened.contents.name], [1, 'First']);
  const { used: copied } = await answered<{ used: { procedure?: { id: string; name: string; number?: number }; agent?: { id: string; name: string } } | null }>(await http(`/api/engine/runs/${runId}/used`), 200);
  assert.deepEqual(copied?.procedure, { id, name: first.contentName, number: 1 }, 'the run does not say its copy held version 1');
  assert.equal(copied?.agent?.id, 'executor');

  const same = await answered<Saved & { unchanged?: boolean }>(await http(`${at}?from=${second.contentName}`, { method: 'PUT', body: called('Second') }), 200);
  assert.deepEqual([same.unchanged, same.procedure.version], [true, '2'], 'a save with nothing changed made a version');

  assert.equal((await http(at, { method: 'DELETE' })).status, 200);
  const restored = await answered<Saved>(await http(`${at}/versions/1/restore`, { method: 'POST', body: '{}' }), 200);
  assert.deepEqual([restored.procedure.version, restored.procedure.name, restored.contentName], ['3', 'First', first.contentName]);
  });

  steps.independent('network-policies', 'only the instance\'s own pods reach its Temporal, Temporal\'s database and Mongo, and only its namespace reaches its SearXNG and Crawl4AI', async () => {
  for (const service of ['searxng', 'crawl4ai']) await kubectl(`-n ${service} rollout status deployment/${service} --timeout=720h`);
  const targets = [
    ['instance.nowrinkles.svc', 80], ['searxng.searxng.svc', 8080], ['crawl4ai.crawl4ai.svc', 11235],
    ['instance-temporal.nowrinkles.svc', 7233], ['instance-temporal-db.nowrinkles.svc', 5432], ['instance-mongo.nowrinkles.svc', 27017],
  ] as const;
  const knock = (only: readonly (typeof targets)[number][]) => `const net = require('net');
const at = ([host, port]) => new Promise((done) => {
  const socket = net.connect(port, host);
  const quiet = setTimeout(() => { socket.destroy(); done('no answer'); }, 5000);
  socket.on('connect', () => { clearTimeout(quiet); socket.destroy(); done('reached'); });
  socket.on('error', (err) => { clearTimeout(quiet); done(err.code); });
});
Promise.all(${JSON.stringify(only)}.map(at)).then((found) => console.log('KNOCKED ' + JSON.stringify(found)));`;
  const image = (await kubectl('-n nowrinkles get deploy instance-backend -o jsonpath="{.spec.template.spec.containers[0].image}"')).trim();
  assert.ok(image, 'the instance\'s backend names no image');
  for (const namespace of ['default', 'nowrinkles']) {
    await kubectl(`run knocker --namespace ${namespace} --restart=Never --image=${image} --image-pull-policy=IfNotPresent --command -- sleep infinity`);
  }
  for (const namespace of ['default', 'nowrinkles']) await kubectl(`-n ${namespace} wait --for=condition=Ready pod/knocker --timeout=720h`);
  const knockFrom = async (namespace: string, only: readonly (typeof targets)[number][] = targets): Promise<Record<string, string>> => {
    const out = await kubectl(`-n ${namespace} exec -i knocker -- node -`, knock(only));
    const found = JSON.parse(out.split('KNOCKED ')[1]!.split('\n')[0]!) as string[];
    return Object.fromEntries(only.map(([host, port], index) => [`${host.split('.')[0]}:${port}`, found[index]!]));
  };
  await until('the network policies knowing the pods started for this check', async () => {
    const answer = (await knockFrom('nowrinkles', [targets[1]]))['searxng:8080'];
    return answer === 'reached' ? true : waiting(`searxng:8080 from nowrinkles answers ${answer}`);
  }, gone);
  const shown = (namespace: string, answers: Record<string, string>) => {
    console.log(`  from ${namespace}: ${Object.entries(answers).map(([target, answer]) => `${target} ${answer}`).join(' · ')}`);
    return answers;
  };
  const stores = ['instance-temporal:7233', 'instance-temporal-db:5432', 'instance-mongo:27017'];
  const elsewhere = shown('default', await knockFrom('default'));
  assert.equal(elsewhere['instance:80'], 'reached', 'a pod in another namespace could not reach the instance\'s backend, so the cluster\'s network proves nothing here');
  for (const closed of [...stores, 'searxng:8080', 'crawl4ai:11235']) assert.notEqual(elsewhere[closed], 'reached', `a pod in another namespace reached ${closed}`);
  const inside = shown('nowrinkles', await knockFrom('nowrinkles'));
  for (const open of ['instance:80', 'searxng:8080', 'crawl4ai:11235']) assert.equal(inside[open], 'reached', `a pod in the instance\'s namespace could not reach ${open}`);
  for (const closed of stores) assert.notEqual(inside[closed], 'reached', `a pod in the instance\'s namespace that is not the instance\'s own reached ${closed}`);
  for (const service of ['searxng', 'crawl4ai']) {
    assert.equal((await kubectl(`-n ${service} get service ${service} -o jsonpath="{.spec.type}"`)).trim(), 'ClusterIP', `${service} is published on the machine's interfaces`);
  }
  for (const namespace of ['default', 'nowrinkles']) await kubectl(`-n ${namespace} delete pod knocker --wait=false`);
  });

  steps.independent('temporal-tls', 'the instance\'s own pods reach its Temporal only over TLS, with a token signed by the instance\'s key, and never its internal frontend', async () => {
  const temporalPod = (await kubectl('-n nowrinkles get pod -l app.kubernetes.io/component=temporal -o jsonpath="{.items[0].status.podIP}"')).trim();
  const probe = temporalProbeScript('instance-live', temporalPod);
  const said = await kubectl(`-n nowrinkles exec -i deploy/instance-backend -- sh -c 'cd /app/apps/backend && cat > temporal-probe.mts && npx tsx temporal-probe.mts; status=$?; rm -f temporal-probe.mts; exit $status'`, probe);
  const temporalAnswers = JSON.parse(said.split('TEMPORAL ')[1]!.split('\n')[0]!) as TemporalProbeResult;
  console.log(`  from the instance's backend pod: ${Object.entries(temporalAnswers).map(([what, answer]) => `${what} ${answer}`).join(' · ')}`);
  assert.deepEqual(temporalProbeProblems(temporalAnswers), []);
  });

  steps.independent('removal-at-root', 'deleting an account is root\'s: the instance removes none and points there', async () => {
  const place = await (await http('/api/auth/account-removal')).json() as { url: string | null };
  assert.equal(place.url, `${ROOT_URL}/#/remove-account`, 'the instance does not send people to root to delete their account');
  assert.equal((await http('/api/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'live' }) })).status, 404, 'the instance still removes accounts itself');
  const held = JSON.parse((await kubectl(`-n nowrinkles exec statefulset/instance-mongo-stores -- sh -c 'mongosh -u admin -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin provisioning --quiet --eval "EJSON.stringify(db.users.find({}, { _id: 1, email: 1, createdAt: 1, space: 1 }).toArray())"'`)).trim()) as Array<{ _id: unknown; email?: string; createdAt?: unknown; space?: { person?: string } }>;
  assert.equal(held.length, 1, `the instance holds someone other than its owner: ${JSON.stringify(held)}`);
  });

  steps.dependent('account-removed', 'a person who put their own Koala on their machine removes their account at root: their Koala removes them and tells root, their machine uninstalls what the join put there, and root removes the account last', async () => {
  await letGo(instanceVm);
  console.log('  the owner\'s machine is stopped, its part done, to make room for the leaving person\'s');
  const { email, password, as: asLeaving } = await invitedPerson(lab, 'instance-live');
  console.log('  a person signed up on root with the code root emailed them');
  const people = async () => json<{ people: Array<{ id: string; email: string; removal?: { state?: { state: string; done?: string[]; reason?: string }; koalaAway?: { machine?: string; since?: string }; machinesAway?: { machine: string; since: string }[] } }> }>(await asOwner('/api/admin/people')).people;
  const leaving = (await people()).find((person) => person.email === email);
  assert.ok(leaving, 'root does not list the new account');
  const THEIRS = `left${STAMP}`;
  const theirKoala = await ownersKoala(root, asLeaving, labSide(root.tlsPort, root.ca, `${THEIRS}.${LAB_DOMAIN}`), { name: THEIRS, label: `inst-left-${STAMP}`, address: LEAVING_LAN, k3sUrl: k3s.url, keep, gone });
  console.log(`  their machine joined and put their Koala, ${THEIRS}, on itself`);
  const instances = () => sh(root.vm, `cd ${ROOT_REPO} && sudo npm run instances --silent -w apps/backend -- list`);
  assert.match(await instances(), new RegExp(theirKoala.id), `root does not list their Koala ${theirKoala.id}`);
  const preview = json<{ email: string; blockers: string[]; instance?: { url: string } }>(await asLeaving('/api/account/removal'));
  assert.equal(preview.email, email);
  assert.deepEqual(preview.blockers, []);
  assert.equal(preview.instance?.url, `https://${THEIRS}.${LAB_DOMAIN}`, 'root does not say their Koala goes with the account');
  assert.equal((await asLeaving('/api/account', { method: 'DELETE', body: { confirm: 'someone-else@example.com' } })).status, 400, 'root removed an account without its email typed');
  assert.equal((await asLeaving('/api/account', { method: 'DELETE', body: { confirm: email } })).status, 403, 'root removed an account without its password');
  const removed = await asLeaving('/api/account', { method: 'DELETE', body: { confirm: email, password } });
  assert.equal(removed.status, 202, removed.body);
  assert.match(removed.setCookies.join('\n'), /koala_sid=;/, 'root did not sign them out');
  assert.equal((await asLeaving('/api/auth/me')).status, 401, 'the removed account is still signed in');
  await until('the account gone from root, once their Koala and their machine said they were done', async () => {
    const person = (await people()).find((entry) => entry.id === leaving.id);
    if (!person) return true;
    const removal = person.removal;
    if (removal?.state?.state === 'failed') throw new Hopeless(`root's removal of the account failed: ${removal.state.reason ?? JSON.stringify(removal)}`);
    const away = [
      ...(removal?.koalaAway ? [`their Koala is away${removal.koalaAway.machine ? ` on ${removal.koalaAway.machine}` : ''} since ${removal.koalaAway.since ?? 'the removal began'}`] : []),
      ...(removal?.machinesAway ?? []).map((machine) => `${machine.machine} is away since ${machine.since}, to be asked to uninstall when it is back`),
    ];
    return waiting(`root still lists ${leaving.id}${removal ? `, its removal ${removal.state?.state ?? 'under way'}${removal.state?.done?.length ? ` past ${removal.state.done.join(', ')}` : ''}` : ''}${away.length ? `: ${away.join('; ')}` : ''}`);
  }, gone);
  assert.doesNotMatch(await instances(), new RegExp(theirKoala.id), `root still lists their Koala ${theirKoala.id}`);
  const joinLeft = (await sh(theirKoala.vm, 'for f in /usr/local/bin/k3s /etc/sudoers.d/koala-k3s /etc/koala/machine-k3s /etc/systemd/system/k3s.service.d/koala-firewall.conf ~/.config/koala/machine.json ~/.config/systemd/user/koala-machine.service; do sudo test -e $f && echo $f; done; true')).trim();
  assert.equal(joinLeft, '', `their machine kept ${joinLeft}`);
  console.log('  root removed the account last, after their Koala removed them and their machine uninstalled what the join put there');
  });

  await steps.run();
  console.log('\ninstance live — PASS');
}

async function whatWasThere(): Promise<void> {
  const [rootVm, instanceVm] = vms();
  const looks: Array<[DisposableVm | undefined, string, string]> = [
    [rootVm, 'root\'s backend', 'sudo journalctl -u nowrinkles.service --no-pager -n 150'],
    [rootVm, 'root\'s workers', 'sudo journalctl -u nowrinkles-workers.service --no-pager -n 100'],
    [rootVm, 'root\'s mail server', 'sudo docker logs --tail 60 nowrinkles-mail'],
    [instanceVm, 'the Koala\'s pods', 'sudo k3s kubectl get pods -A -o wide'],
    [instanceVm, 'the Koala\'s backend', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-backend --tail=150'],
    [instanceVm, 'the Koala\'s engine worker', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-worker-engine --tail=80'],
    [instanceVm, 'the Koala\'s network policies', 'sudo k3s kubectl get networkpolicy -A'],
  ];
  for (const [vm, what, command] of looks) {
    if (!vm) continue;
    const seen = await inVm(vm, `bash -lc ${JSON.stringify(`${command} 2>&1 || true`)}`);
    console.error(`\n── ${what} ──\n${seen.out}`);
  }
}

async function whatWasThereSaid(): Promise<void> {
  await whatWasThere().catch((reason: Error) => console.error(`  what the VMs said could not be read: ${reason.message}`));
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
