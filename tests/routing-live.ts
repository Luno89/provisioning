import { markFailing } from './lib/failure-evidence.js';
import assert from 'node:assert/strict';
import { stillDown } from '@koala/engine-core/failures';
import { resolve } from 'node:path';
import { type DisposableVm } from './lib/disposable-vm.js';
import { handOff, sessionFrom, signedInLanding, type Hop, type Side } from './lib/handoff.js';
import { inVm, labSide, sh, untilRootReady } from './lib/lab-root.js';
import { labFetch } from './lib/lab-fetch.js';
import { invitedPerson } from './lib/lab-world.js';
import { holdsForNext, WORLD_A_WATCH_MINUTES, worldA, type WorldA } from './lib/world-a.js';
import { LAB_DOMAIN, ROOT_REPO, ROOT_URL } from './lib/release-lab.js';
import { until, Hopeless, waiting } from './lib/until.js';
import { instanceServiceToken } from './lib/instance-token.js';
import { readyAt } from '../apps/backend/src/platform/testing/ready-at.js';
import { liveSteps, made, StepsFailed } from './lib/live-steps.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const WATCH_MINUTES = WORLD_A_WATCH_MINUTES;
const CADDY = 'nowrinkles-caddy';

const step = (message: string) => console.log(`\n▶ ${message}`);
const json = <T>(answer: Hop): T => JSON.parse(answer.body) as T;

interface Mail { Subject: string; To: Array<{ Address: string }> }

let world: WorldA | undefined;
const vms = (): readonly DisposableVm[] => world?.vms ?? [];

async function main(): Promise<void> {
  const lab = await worldA('routing-live', REPO, step);
  world = lab;
  const { root, atRoot, asOwner, gone, mailbox, stamp, atKoala, koala: placed } = lab;
  const NAME = placed.name;
  const at = (host: string): Side => labSide(root.tlsPort, root.ca, host);
  const send = labFetch(root.ca);
  const rootBase = `https://app.${LAB_DOMAIN}:${root.tlsPort}`;
  const routeFile = () => sh(root.vm, `sudo docker exec ${CADDY} cat /etc/caddy/instances/${NAME}.caddy`);
  const messages = async () => (await (await fetch(`${mailbox.api}/api/v1/messages`)).json() as { messages: Mail[] }).messages;
  const vm = placed.vm;
  const kubectl = (args: string) => sh(vm, `sudo k3s kubectl ${args}`);
  const backend = 'sudo k3s kubectl -n nowrinkles';
  let madeCluster: string | undefined;
  let cookie: string | undefined;
  let madeDeploymentId: string | undefined;
  let madeNamespace: string | undefined;
  let madeFlatEdgeCookie: string | undefined;
  const onInstance: Side = (path, init = {}) => atKoala(path, { ...init, cookie: made(cookie, 'the owner\'s session on the instance') });
  const ownerAddress = async () => {
    const ownerEmail = json<{ email?: string; user?: { email?: string } }>(await asOwner('/api/auth/me'));
    const address = ownerEmail.email ?? ownerEmail.user?.email;
    assert.ok(address, 'root does not know the owner\'s address');
    return address;
  };
  const steps = liveSteps('routing-live', { whenFailed: whatWasThereSaid });

  steps.independent('root-on-mesh', 'root is on its own mesh as the platform, and its Caddy answers a name nobody has with nothing', async () => {
  const rootMeshIp = (await sh(root.vm, 'sudo tailscale ip -4 | head -n1')).trim();
  assert.match(rootMeshIp, /^\d+\.\d+\.\d+\.\d+$/, `root has no address on its mesh: ${rootMeshIp}`);
  console.log(`  root is ${rootMeshIp} on the mesh`);
  await until('Caddy answering a name nobody has with nothing', async () => { const answer = await at(`nobody-${NAME}.${LAB_DOMAIN}`)('/'); return answer.status === 404 ? true : waiting(`it answered ${answer.status}`); }, gone);
  });

  steps.independent('name-check', `someone with no Koala yet picks a name: a dashed one and one the platform keeps are refused; the owner's own "${NAME}" is theirs`, async () => {
  const newcomer = await invitedPerson(lab, `routing-live-${stamp}`);
  const dashed = json<{ ok: boolean; problem?: string }>(await newcomer.as(`/api/instances/name-check?name=rt${stamp}-x`));
  assert.equal(dashed.ok, false);
  assert.match(dashed.problem ?? '', /no dashes/);
  assert.match(json<{ problem?: string }>(await newcomer.as('/api/instances/name-check?name=mesh')).problem ?? '', /kept for the platform/);
  const good = json<{ ok: boolean; address?: string }>(await asOwner(`/api/instances/name-check?name=${NAME}`));
  assert.deepEqual(good, { ok: true, address: `https://${NAME}.${LAB_DOMAIN}` });
  const left = await newcomer.as('/api/account', { method: 'DELETE', body: { confirm: newcomer.email, password: newcomer.password } });
  assert.equal(left.status, 202, left.body);
  await until('the newcomer\'s account gone from root', async () => {
    const people = json<{ people: Array<{ email: string }> }>(await asOwner('/api/admin/people')).people;
    return people.some((person) => person.email === newcomer.email) ? waiting(`root still lists ${newcomer.email}`) : true;
  }, gone);
  });

  steps.dependent('koala-on-machine', `the owner's machine, joined by root's machine command, holds their Koala, "${NAME}"`, async () => {
  const mine = json<{ instance: { id: string; name?: string; url: string } | null }>(await asOwner('/api/instances/mine')).instance;
  assert.equal(mine?.name, NAME);
  assert.equal(mine?.url, `https://${NAME}.${LAB_DOMAIN}`);
  const machines = json<{ machines: Array<{ id: string; holdsKoala: boolean; online: boolean }> }>(await asOwner('/api/my-machines')).machines;
  const holding = machines.filter((machine) => machine.holdsKoala && machine.online);
  assert.equal(holding.length, 1, `root does not list the machine holding Koala: ${JSON.stringify(machines)}`);
  madeCluster = `machine-${holding[0]!.id}`;
  });

  steps.dependent('through-caddy', `https://${NAME}.${LAB_DOMAIN} answers through root's Caddy, over the mesh`, async () => {
  await until('root\'s route to the instance where its Caddy reads it', async () => ((await inVm(root.vm, `sudo docker exec ${CADDY} test -f /etc/caddy/instances/${NAME}.caddy`)).code === 0 ? true : waiting(`no instances/${NAME}.caddy in Caddy yet`)), gone);
  const signInPage = await until('the instance through Caddy', async () => {
    const answer = await atKoala('/api/auth/sign-in');
    return answer.status === 200 ? answer : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`);
  }, gone);
  console.log(`  ${signInPage.status} from the instance`);
  });

  steps.dependent('sign-in', 'signing in at root lands on the instance at its own address', async () => {
  const { exchange, location, startCookie } = await handOff(asOwner, atKoala);
  assert.equal(location, `https://${NAME}.${LAB_DOMAIN}/api/auth/oidc/start`, `root sent the owner to ${location}`);
  assert.ok(startCookie?.startsWith('__Host-koala_sid='), `the sign-in was not bound to this browser with a __Host- cookie: ${startCookie}`);
  assert.ok(signedInLanding(exchange), `the instance did not sign its owner in: ${exchange.status} ${exchange.body.slice(0, 300)}`);
  const sessionLine = exchange.setCookies.find((line) => /^__Host-koala_sid=/.test(line)) ?? '';
  const session = sessionLine.split(';')[0]!;
  const attributes = sessionLine.split(';').map((part) => part.trim().toLowerCase());
  assert.ok(session.startsWith('__Host-koala_sid='), `over https the instance sets a __Host- cookie: ${exchange.setCookies.join(' | ')}`);
  assert.ok(attributes.includes('secure') && attributes.includes('path=/') && !attributes.some((part) => part.startsWith('domain=')), `the session cookie is Secure, for / and no Domain: ${attributes.join('; ')}`);
  assert.equal((await atKoala('/api/auth/me', { cookie: session.replace('__Host-koala_sid=', 'koala_sid=') })).status, 401, 'a plain session cookie, which a site next door could plant, is not read over https');
  console.log('  the session is a __Host- cookie, and the plain name is not read');
  cookie = session;
  });

  steps.independent('owner-email', 'the instance emails its owner through root, which sends only to the owner\'s address', async () => {
  const address = await ownerAddress();
  const notifications = json<{ email: string; available: { ok: boolean } }>(await onInstance('/api/notifications'));
  assert.equal(notifications.available.ok, true, 'the instance says it cannot send email');
  const tested = await onInstance('/api/notifications/test-email', { method: 'POST' });
  assert.equal(tested.status, 200, tested.body);
  const delivered = await until('the email at root\'s mailbox', async () => {
    const listed = await messages();
    return listed.find((message) => message.Subject === 'Koala can email you') ?? waiting(`${listed.length} messages, none with that subject`);
  }, gone);
  assert.equal(delivered.To[0]?.Address, address);
  console.log(`  delivered to ${address}`);
  });

  steps.dependent('deploy-books', 'an app deployed on the instance\'s own cluster is published at its flat address', async () => {
  const koalasCluster = made(madeCluster, 'the instance\'s cluster');
  console.log(`  the instance's own cluster is ${koalasCluster}`);
  assert.equal(json<Array<{ id: string }>>(await onInstance('/api/clusters'))[0]?.id, koalasCluster, 'the instance does not list its machine\'s cluster as its own');
  const deployed = await onInstance('/api/deployments', { method: 'POST', body: { name: 'books', clusterId: koalasCluster, appType: 'audiobookshelf', strategy: 'native' } });
  assert.equal(deployed.status, 202, deployed.body);
  const deploymentId = json<{ id: string }>(deployed).id;
  madeDeploymentId = deploymentId;
  const books = await until('the app running', async () => {
    const list = json<Array<{ id: string; status: string; namespace?: string; clusterId?: string }>>(await onInstance('/api/deployments'));
    const found = list.find((entry) => entry.id === deploymentId);
    if (!found) throw new Hopeless('the deployment is gone from the list');
    if (found.status === 'failed') throw new Hopeless('the app failed to deploy');
    return found.status === 'running' ? found : waiting(`books is ${found.status}`);
  }, gone);
  assert.equal(books.clusterId, koalasCluster, 'the app\'s record does not name the machine\'s cluster');
  assert.match(books.namespace ?? '', /^books-[a-f0-9]{6}$/, 'the app has a namespace of its own');
  madeNamespace = books.namespace;
  });

  steps.dependent('monitoring-then-exposed', 'the instance\'s cluster got monitoring before the app, and the app has its probe in its namespace', async () => {
  const deploymentId = made(madeDeploymentId, 'books\' deployment');
  const books = { namespace: made(madeNamespace, 'books\' namespace') };
  console.log(`  books runs in ${books.namespace}`);
  const monitoring = await sh(vm, `sudo k3s kubectl get probe app -n ${books.namespace} -o name && sudo k3s kubectl get service blackbox-exporter -n monitoring -o name && sudo ~/.local/share/koala/bin/helm --kubeconfig /etc/rancher/k3s/k3s.yaml list -n monitoring -q`);
  assert.match(monitoring, /probe\.monitoring\.coreos\.com\/app/);
  assert.match(monitoring, /kube-prometheus-stack/);
  console.log(`  ${monitoring.trim().split('\n').join(', ')}`);
  const exposed = await onInstance(`/api/deployments/${deploymentId}/expose`, { method: 'POST', body: { mode: 'public' } });
  assert.equal(exposed.status, 200, exposed.body);
  const exposedData = json<{ publicExposureUrl: string; publicAccess?: string }>(exposed);
  assert.equal(exposedData.publicExposureUrl, `https://books-${NAME}.${LAB_DOMAIN}`);
  assert.equal(exposedData.publicAccess, 'private', 'a newly exposed public app must default to private');
  });

  const edgeSignIn = async (host: string, path = '/'): Promise<string> => {
    const start = await until(`edge handoff redirect at ${host}`, async () => {
      const answer = await at(host)(path, { headers: { accept: 'text/html' } });
      return answer.status === 302 && answer.location.includes('/api/edge/start?')
        ? answer
        : waiting(`${answer.status} loc=${answer.location || 'none'}: ${answer.body.slice(0, 120)}`);
    }, gone);
    const startUrl = new URL(start.location);
    const handoff = await onInstance(`${startUrl.pathname}${startUrl.search}`);
    assert.equal(handoff.status, 302, `edge start did not hand off: ${handoff.status} ${handoff.body}`);
    const cbUrl = new URL(handoff.location);
    assert.equal(cbUrl.hostname, host, `edge handoff pointed at ${cbUrl.hostname}, not ${host}`);
    const cb = await at(host)(`${cbUrl.pathname}${cbUrl.search}`);
    assert.equal(cb.status, 302, `edge callback answered ${cb.status}: ${cb.body}`);
    const edgeLine = cb.setCookies.find((line) => /^__Host-koala_edge=/.test(line)) ?? '';
    assert.ok(edgeLine.startsWith('__Host-koala_edge='), `edge callback set no __Host-koala_edge cookie: ${cb.setCookies.join(' | ')}`);
    return edgeLine.split(';')[0]!;
  };

  steps.dependent('private-by-default', 'the exposed app is private by default: unauthenticated API calls get 401, browsers hand off via Koala, OAuth Bearer works and revokes, and public opt-in works', async () => {
  const deploymentId = made(madeDeploymentId, 'books\' deployment');
  const anonApi = await until('unauthenticated API request refused at the edge', async () => {
    const answer = await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { headers: { accept: 'application/json' } });
    return answer.status === 401 ? answer : waiting(`${answer.status}: ${answer.body.slice(0, 120)}`);
  }, gone);
  assert.equal(anonApi.headers?.['www-authenticate'], 'Bearer');
  const flatEdgeCookie = await edgeSignIn(`books-${NAME}.${LAB_DOMAIN}`);
  madeFlatEdgeCookie = flatEdgeCookie;
  const app = await until('the app at its address with the edge cookie', async () => {
    const answer = await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { cookie: flatEdgeCookie, headers: { accept: 'text/html' } });
    return answer.status < 400 ? answer : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`);
  }, gone);
  console.log(`  ${app.status} from books-${NAME}.${LAB_DOMAIN} (edge-authenticated)`);

  const createdClient = await onInstance(`/api/deployments/${deploymentId}/oauth-clients`, { method: 'POST', body: { name: 'routing-live-ci' } });
  assert.equal(createdClient.status, 201, createdClient.body);
  const oauth = json<{ clientId: string; clientSecret: string; resource: string }>(createdClient);
  const tokenRes = await send(`${rootBase}/oidc/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${oauth.clientId}:${oauth.clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'koala:app', resource: oauth.resource }).toString(),
  });
  assert.equal(tokenRes.status, 200, await tokenRes.clone().text());
  const { access_token: appJwt } = await tokenRes.json() as { access_token: string };
  assert.ok(appJwt, 'root issued no app bearer JWT');
  const bearerAllowed = await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { headers: { accept: 'application/json', authorization: `Bearer ${appJwt}` } });
  assert.ok(bearerAllowed.status < 400, `app refused valid OAuth bearer JWT: ${bearerAllowed.status}`);
  const revokedClient = await onInstance(`/api/deployments/${deploymentId}/oauth-clients/${encodeURIComponent(oauth.clientId)}`, { method: 'DELETE' });
  assert.equal(revokedClient.status, 200, revokedClient.body);
  const bearerRevoked = await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { headers: { accept: 'application/json', authorization: `Bearer ${appJwt}` } });
  assert.equal(bearerRevoked.status, 401, `revoked OAuth client token was still accepted: ${bearerRevoked.status}`);

  const openedPublic = await onInstance(`/api/deployments/${deploymentId}/public-access`, { method: 'PUT', body: { access: 'public' } });
  assert.equal(openedPublic.status, 200, openedPublic.body);
  const publicOk = await until('public opt-in allowing unauthenticated visitor', async () => {
    const answer = await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { headers: { accept: 'application/json' } });
    return answer.status < 400 ? answer : waiting(`${answer.status}`);
  }, gone);
  assert.ok(publicOk.status < 400);
  const relocked = await onInstance(`/api/deployments/${deploymentId}/public-access`, { method: 'PUT', body: { access: 'private' } });
  assert.equal(relocked.status, 200, relocked.body);
  await until('relocked app refusing unauthenticated visitor again', async () => {
    const answer = await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { headers: { accept: 'application/json' } });
    return answer.status === 401 ? true : waiting(`${answer.status}`);
  }, gone);
  assert.equal((await at(`books-nobody${NAME}.${LAB_DOMAIN}`)('/')).status, 404, 'another person\'s name gets nothing');
  });

  steps.independent('group-routing', 'root routes a group the instance claims to its edge, and frees it when the instance lets it go', async () => {
  const clientKey = (await kubectl('get secret instance-keys -n nowrinkles -o jsonpath={.data.INSTANCE_CLIENT_KEY} | base64 -d')).trim();
  assert.ok(clientKey, 'the instance keeps no key of its own to sign in to root with');
  const asInstance = async (path: string, init: RequestInit = {}) => send(`${rootBase}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-instance-id': placed.id, authorization: `Bearer ${await instanceServiceToken({ rootForHost: rootBase, rootIssuedAs: ROOT_URL }, placed.id, clientKey, send)}`, ...(init.headers ?? {}) } });
  const group = `g${NAME}`;
  const ownName = await (await asInstance(`/api/instances/groups/check?name=${NAME}`)).json() as { ok: boolean; problem?: string };
  assert.equal(ownName.ok, false, 'the instance\'s own name is not a group');
  const claimed = await asInstance('/api/instances/groups', { method: 'PUT', body: JSON.stringify({ projectId: 'shared-project', name: group }) });
  assert.equal(claimed.status, 200, await claimed.clone().text());
  await until(`root's matcher for ${group}`, async () => ((await routeFile()).includes(`@apps_${group}`) ? true : waiting(`${NAME}.caddy has no @apps_${group} yet`)), gone);
  const viaGroup = await until(`${group} routed to the edge`, async () => {
    const answer = await at(`books-${group}.${LAB_DOMAIN}`)('/');
    return answer.status === 404 && answer.headers?.['x-koala-edge'] === NAME ? answer : waiting(`${answer.status}, edge ${String(answer.headers?.['x-koala-edge'] ?? 'none')}`);
  }, gone);
  console.log(`  ${viaGroup.status} from books-${group}.${LAB_DOMAIN}, answered by the edge of ${NAME}`);
  const freed = await asInstance('/api/instances/groups/shared-project', { method: 'DELETE' });
  assert.equal(freed.status, 200, await freed.clone().text());
  await until(`root's matcher for ${group} gone`, async () => ((await routeFile()).includes(`@apps_${group}`) ? waiting(`${NAME}.caddy still has @apps_${group}`) : true), gone);
  await until(`${group} answering nothing again`, async () => {
    const answer = await at(`books-${group}.${LAB_DOMAIN}`)('/');
    return answer.status === 404 && answer.headers?.['x-koala-edge'] === undefined ? true : waiting(`${answer.status}, edge ${String(answer.headers?.['x-koala-edge'] ?? 'none')}`);
  }, gone);
  });

  steps.dependent('nested-addresses', 'the owner switches to nested addresses: issuing, then ready, and both addresses answer', async () => {
  const deploymentId = made(madeDeploymentId, 'books\' deployment');
  const flatEdgeCookie = made(madeFlatEdgeCookie, 'the edge cookie of books\' flat address');
  const switched = await onInstance('/api/instance-addresses', { method: 'PUT', body: { nested: true } });
  assert.equal(switched.status, 200, switched.body);
  assert.deepEqual(json<{ nested: boolean; state: string }>(switched), { nested: true, state: 'issuing', name: NAME, domain: LAB_DOMAIN });
  await until('the nested certificate', async () => { const state = json<{ state?: string }>(await onInstance('/api/instance-addresses')).state; return state === 'ready' ? true : waiting(`the certificate is ${state ?? 'not asked for'}`); }, gone);
  const shown = await until('the app showing its nested address', async () => {
    const found = json<Array<{ id: string; publicExposureUrl?: string }>>(await onInstance('/api/deployments')).find((entry) => entry.id === deploymentId);
    return found?.publicExposureUrl === `https://books.${NAME}.${LAB_DOMAIN}` ? found.publicExposureUrl : waiting(`it shows ${found?.publicExposureUrl ?? 'no address'}`);
  }, gone);
  console.log(`  the app shows ${shown}`);
  const nestedEdgeCookie = await edgeSignIn(`books.${NAME}.${LAB_DOMAIN}`);
  assert.equal((await at(`books.${NAME}.${LAB_DOMAIN}`)('/', { cookie: flatEdgeCookie, headers: { accept: 'application/json' } })).status, 401, 'flat host edge cookie must not replay on nested host');
  const nested = await until('the app at its nested address', async () => {
    const answer = await at(`books.${NAME}.${LAB_DOMAIN}`)('/', { cookie: nestedEdgeCookie, headers: { accept: 'text/html' } });
    return answer.status < 400 ? answer : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`);
  }, gone);
  assert.ok(nested.status < 400);
  assert.ok((await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { cookie: flatEdgeCookie, headers: { accept: 'text/html' } })).status < 400, 'the flat address still answers');
  });

  steps.dependent('connection-gone-mail', 'root tells the owner when their instance\'s connection to it is gone, and once when it is back', async () => {
  const address = await ownerAddress();
  const mailTo = async (subject: RegExp) => until(`an email "${subject.source}" at root's mailbox`, async () => {
    const listed = await messages();
    return listed.find((message) => subject.test(message.Subject)) ?? waiting(`${listed.length} messages, none matching`);
  }, gone);
  await sh(vm, `${backend} set env deployment/instance-backend WATCH_UNREACHABLE_MINUTES=${WATCH_MINUTES} && ${backend} rollout status deployment/instance-backend`);
  await until('the instance through Caddy after its threshold changed', async () => { const answer = await atKoala('/api/auth/sign-in'); return answer.status === 200 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);
  await sh(vm, `${backend} scale deployment/instance-backend --replicas=0`);
  const down = await mailTo(new RegExp(`Your instance ${NAME} .* has not answered for \\d+ minutes`));
  assert.equal(down.To[0]?.Address, address, 'root told someone other than the owner');
  const downSince = await until('root\'s page saying the instance is not answering', async () => {
    const answer = json<{ instance?: { unreachableSince?: string } | null }>(await asOwner('/api/identity/instance'));
    return answer.instance?.unreachableSince ?? waiting(answer.instance ? 'root says it answers' : 'root has no instance');
  }, gone);
  console.log(`  ${down.Subject}; root's page says not answering since ${downSince}`);
  await sh(vm, `${backend} scale deployment/instance-backend --replicas=1 && ${backend} rollout status deployment/instance-backend`);
  const back = await mailTo(new RegExp(`Your instance ${NAME} .* answers again`));
  assert.equal(back.To[0]?.Address, address);
  await until('root\'s page no longer saying it is down', async () => {
    const answer = json<{ instance?: { unreachableSince?: string } | null }>(await asOwner('/api/identity/instance'));
    return answer.instance && !answer.instance.unreachableSince ? true : waiting(answer.instance ? `root says it has not answered since ${answer.instance.unreachableSince}` : 'root has no instance');
  }, gone);
  console.log(`  ${back.Subject}`);
  });

  steps.dependent('root-down-attention', 'the instance shows root not answering on Home, under Needs you, and clears it when root answers again', async () => {
  await until('the instance through Caddy before root stops', async () => { const answer = await onInstance('/api/auth/me'); return answer.status === 200 ? true : waiting(`/api/auth/me answered ${answer.status}`); }, gone);
  await sh(root.vm, 'sudo systemctl stop nowrinkles.service');
  const downOnHome = async (): Promise<{ downs: { dependency: string; since: string }[]; unread: string[] }> => {
    const home = json<{ needsYou: { lines: Array<{ kind: string; downs?: { dependency: string; since: string }[] }>; unread: Array<{ what: string; why: string }> } }>(await onInstance('/api/home'));
    return { downs: home.needsYou.lines.flatMap((line) => (line.kind === 'dependency' ? line.downs ?? [] : [])), unread: home.needsYou.unread.map((unread) => `${unread.what} (${unread.why})`) };
  };
  const rootDown = await until('the instance to call root down', async () => {
    const { downs } = await downOnHome();
    return downs.find((dependency) => dependency.dependency === 'root') ?? waiting(`down: ${downs.map((dependency) => dependency.dependency).join(', ') || 'nothing'}`);
  }, gone);
  console.log(`  root not answering since ${rootDown.since}`);
  await sh(root.vm, 'sudo systemctl start nowrinkles.service nowrinkles-workers.service');
  await untilRootReady('root saying it is ready again', readyAt(atRoot), root.vm, gone);
  await until('the instance to clear root down', async () => {
    const { downs, unread } = await downOnHome();
    if (unread.length > 0) return waiting(`Home could not read ${unread.join('; ')}`);
    return !downs.some((dependency) => dependency.dependency === 'root') ? true : waiting(`down: ${downs.map((dependency) => dependency.dependency).join(', ')}`);
  }, gone);
  console.log('  cleared once root answers again');
  });

  steps.independent('sign-out-everywhere', 'signing out everywhere at root ends the session on the instance and revokes owner API clients at once', async () => {
  const deploymentId = made(madeDeploymentId, 'books\' deployment');
  const flatEdgeCookie = made(madeFlatEdgeCookie, 'the edge cookie of books\' flat address');
  const session = made(cookie, 'the owner\'s session on the instance');
  const apiBeforeSignOut = await onInstance(`/api/deployments/${deploymentId}/oauth-clients`, { method: 'POST', body: { name: 'routing-live-signout-revoke' } });
  assert.equal(apiBeforeSignOut.status, 201, apiBeforeSignOut.body);
  const apiToRevoke = json<{ clientId: string; clientSecret: string; resource: string }>(apiBeforeSignOut);
  assert.equal((await atKoala('/api/auth/me', { cookie: session })).status, 200, 'the instance session no longer worked before the sign-out');
  const ended = await asOwner('/api/auth/sessions/end-others', { method: 'POST', body: {} });
  assert.equal(ended.status, 200, `root did not sign the owner out everywhere: ${ended.status}`);
  const endedBody = json<{ ended: boolean; revokedApiClients?: number }>(ended);
  assert.ok((endedBody.revokedApiClients ?? 0) >= 1, `expected revokedApiClients >= 1, got ${ended.body}`);
  const revokedTokenRes = await send(`${rootBase}/oidc/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${apiToRevoke.clientId}:${apiToRevoke.clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'koala:app', resource: apiToRevoke.resource }).toString(),
  });
  assert.equal(revokedTokenRes.status, 401, `API client was not revoked on sign-out everywhere: ${revokedTokenRes.status}`);
  const logoutDeliveries = async () => JSON.parse((await sh(root.vm, `sudo docker exec $(sudo docker ps --filter label=com.docker.compose.service=mongodb --format '{{.Names}}' | head -1) mongosh --quiet "mongodb://admin:$(sudo grep '^MONGO_ROOT_PASSWORD=' ${ROOT_REPO}/.env | cut -d= -f2-)@127.0.0.1:27017/provisioning?authSource=admin" --eval 'JSON.stringify(db.logoutDeliveries.find({}, { _id: 0, url: 1, attempts: 1, lastError: 1 }).toArray())'`)).trim()) as Array<{ url: string; attempts?: number; lastError?: string }>;
  await until('the instance to hear from root that the owner signed out everywhere', async () => {
    if ((await atKoala('/api/auth/me', { cookie: session })).status === 401) return true;
    const failing = (await logoutDeliveries()).find((delivery) => delivery.lastError);
    if (failing && /CERT|certificate|ENOTFOUND|EAI_AGAIN/i.test(failing.lastError!)) throw new Hopeless(`root cannot tell the instance at ${failing.url}: ${failing.lastError}`);
    if (failing) throw stillDown(`root has tried ${failing.attempts ?? 0} times to tell the instance at ${failing.url}: ${failing.lastError}`);
    return waiting('the instance still takes the session');
  }, gone);
  console.log('  the instance refuses the session root revoked');
  assert.equal((await at(`books-${NAME}.${LAB_DOMAIN}`)('/', { cookie: flatEdgeCookie, headers: { accept: 'application/json' } })).status, 401, 'signing out everywhere must immediately revoke edge app cookies too');
  });

  steps.dependent('put-back', 'routing puts back what it changed: books removed, flat addresses again, instance-backend\'s env as it was, and world A as the next suite expects', async () => {
  const deploymentId = made(madeDeploymentId, 'books\' deployment');
  const { exchange: again } = await handOff(asOwner, atKoala);
  assert.ok(signedInLanding(again), `the instance did not sign its owner in again: ${again.status} ${again.body.slice(0, 300)}`);
  const onInstanceAgain: Side = (path, init = {}) => atKoala(path, { ...init, cookie: sessionFrom(again.setCookies) ?? '' });
  const removedBooks = await onInstanceAgain(`/api/deployments/${deploymentId}`, { method: 'DELETE' });
  assert.ok(removedBooks.status < 300, removedBooks.body);
  await until('books gone from the instance', async () => {
    const found = json<Array<{ id: string; status: string }>>(await onInstanceAgain('/api/deployments')).find((entry) => entry.id === deploymentId);
    return found ? waiting(`books is ${found.status}`) : true;
  }, gone);
  const flat = await onInstanceAgain('/api/instance-addresses', { method: 'PUT', body: { nested: false } });
  assert.equal(flat.status, 200, flat.body);
  assert.equal(json<{ nested: boolean }>(flat).nested, false);
  await sh(vm, `${backend} set env deployment/instance-backend WATCH_UNREACHABLE_MINUTES- && ${backend} rollout status deployment/instance-backend`);
  await until('the instance through Caddy once its threshold is back', async () => { const answer = await atKoala('/api/auth/sign-in'); return answer.status === 200 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);
  const clearedMail = await fetch(`${lab.mailbox.api}/api/v1/messages`, { method: 'DELETE' });
  assert.ok(clearedMail.ok, `could not clear Mailpit messages: ${clearedMail.status}`);
  await holdsForNext(lab, 'routing-live');
  });

  await steps.run();
  console.log('\nrouting live — PASS');
}

async function whatWasThere(): Promise<void> {
  const [rootVm, instanceVm] = vms();
  const looks: Array<[DisposableVm | undefined, string, string]> = [
    [rootVm, 'root\'s backend', 'sudo journalctl -u nowrinkles.service --no-pager -n 150'],
    [rootVm, 'root\'s workers', 'sudo journalctl -u nowrinkles-workers.service --no-pager -n 100'],
    [rootVm, 'root\'s Caddy', 'sudo tail -n 80 /var/log/koala-caddy/caddy.log'],
    [rootVm, 'root\'s mail server', 'sudo docker logs --tail 60 nowrinkles-mail'],
    [instanceVm, 'the Koala\'s pods', 'sudo k3s kubectl get pods -A -o wide'],
    [instanceVm, 'the Koala\'s backend', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-backend --tail=150'],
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
