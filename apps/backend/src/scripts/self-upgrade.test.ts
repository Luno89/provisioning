import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { UPGRADE_WORDS, withWhy } from '../instances/index.js';
import { checkInJob, helmRan, NEW_RELEASE, PULLING, READY, rolledOut, runningPod, STARTING, upgradingCluster } from '../instances/testing/upgrading-cluster.js';
import { selfUpgrade } from './self-upgrade.js';

const ROOT = 'https://root.koala.test';
const CHART = 'the chart root released';
const DIGEST = `sha256:${'e'.repeat(64)}`;
const UPGRADING = UPGRADE_WORDS.upgrading('old111', 'new222');

function rootReleasing(release: { dataVersion?: number; digest?: string; imageTag?: string; askedAt?: string } = {}, chartAnswer?: () => Response) {
  const told: Array<Record<string, unknown>> = [];
  const released = { imageTag: 'new222', chartUrl: `${ROOT}/api/instances/chart`, digest: DIGEST, chartSha256: createHash('sha256').update(CHART).digest('hex'), ...release };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const where = String(url);
    if (where === `${ROOT}/api/instances/release`) return Response.json(released);
    if (where === released.chartUrl) return chartAnswer ? chartAnswer() : new Response(CHART);
    if (where === `${ROOT}/api/instances/status`) {
      told.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ ok: true });
    }
    return new Response('not here', { status: 404 });
  };
  return { root: { url: ROOT, instanceId: 'inst-1', token: async () => 'service-token' }, fetch, told };
}

const upgrade = (root: ReturnType<typeof rootReleasing>, cluster: ReturnType<typeof upgradingCluster>, dataVersion = 0, current = 'old111') =>
  selfUpgrade({ root: root.root, fetch: root.fetch, release: { name: 'luno', namespace: 'nowrinkles', current, dataVersion, pod: 'luno-self-upgrade-a-x7k2p' }, cluster: cluster.cluster, log: () => undefined });

describe('an instance applying the chart root released for it', () => {
  it('leaves the upgrade to a check-in that started before it and still runs, however each was started, changing nothing and telling root nothing', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([[rolledOut('3', READY, true)]], [], '', [
      checkInJob('upgrade-to-candidate', '2026-12-06T13:00:00Z', true),
      checkInJob('luno-self-upgrade-a', '2026-12-06T14:00:00Z', true),
      checkInJob('luno-self-upgrade-old', '2026-12-06T12:00:00Z', false),
    ]);
    expect(await upgrade(root, kube)).toBe(true);
    expect(helmRan(kube.ran)).toEqual([]);
    expect(root.told).toEqual([]);
  });

  it('upgrades to the image by its digest and tells root it upgraded, with the revision it now runs', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]]);
    expect(await upgrade(root, kube)).toBe(true);
    expect(helmRan(kube.ran)).toEqual(['helm upgrade']);
    expect(kube.ran.find((line) => line.startsWith('helm upgrade'))).toContain(`--set image.tag=new222 --set-string image.digest=${DIGEST}`);
    expect(root.told.map(({ status, detail, imageTag, revision }) => ({ status, detail, imageTag, revision }))).toEqual([
      { status: 'installing', detail: UPGRADING, imageTag: undefined, revision: undefined },
      { status: 'installing', detail: UPGRADE_WORDS.upgraded('new222'), imageTag: 'new222', revision: 3 },
    ]);
  });

  it('starts the new beside the old when the machine has the memory for both, rendering the dry-run with sideBySide=true so a prior stop-first upgrade does not hide side-by-side needs', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]]);
    expect(await upgrade(root, kube)).toBe(true);
    expect(kube.ran.find((line) => line.startsWith('helm upgrade') && line.includes('--dry-run'))).toContain('--set upgrade.sideBySide=true');
    expect(kube.ran.find((line) => line.startsWith('helm upgrade') && !line.includes('--dry-run'))).toContain('--set upgrade.sideBySide=true');
  });

  it('tells root first that the machine has not the memory to run the old and new side by side, then stops the old before starting the new', async () => {
    const root = rootReleasing();
    const tight = { allocatable: '4Gi', pods: [runningPod('luno-backend-old', '1Gi'), runningPod('prometheus', '512Mi')], usage: [{ metadata: { namespace: 'nowrinkles', name: 'prometheus' }, containers: [{ usage: { memory: '1536Mi' } }] }], manifest: NEW_RELEASE };
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]], [], '', undefined, tight);
    expect(await upgrade(root, kube)).toBe(true);
    expect(root.told.map(({ status, detail }) => ({ status, detail }))).toEqual([
      { status: 'installing', detail: UPGRADING },
      { status: 'installing', detail: UPGRADE_WORDS.withoutRoom('old111', 'new222', '1.5 GB', '2.0 GB') },
      { status: 'installing', detail: UPGRADE_WORDS.upgraded('new222') },
    ]);
    expect(kube.ran.find((line) => line.startsWith('helm upgrade') && !line.includes('--dry-run'))).toContain('--set upgrade.sideBySide=false');
  });

  it('tells root the machine has no memory unclaimed when what runs already claims more than the machine gives pods, never a negative size', async () => {
    const root = rootReleasing();
    const full = { allocatable: '2Gi', pods: [runningPod('luno-backend-old', '1Gi'), runningPod('prometheus', '1536Mi')], usage: [], manifest: NEW_RELEASE };
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]], [], '', undefined, full);
    expect(await upgrade(root, kube)).toBe(true);
    expect(root.told[1]).toMatchObject({ status: 'installing', detail: UPGRADE_WORDS.withoutRoom('old111', 'new222', undefined, '2.0 GB') });
    expect(String(root.told[1]?.detail)).toMatch(/^This machine has no memory unclaimed, and running old111 and new222 side by side needs 2\.0 GB/);
  });

  it('stops the old before starting the new when the machine\'s memory cannot be measured, telling root why first', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]], [], '', undefined, 'unmeasured');
    expect(await upgrade(root, kube)).toBe(true);
    expect(root.told[1]).toMatchObject({ status: 'installing', detail: expect.stringContaining(UPGRADE_WORDS.unmeasured('old111', 'new222', '')) as unknown });
    expect(kube.ran.find((line) => line.startsWith('helm upgrade') && !line.includes('--dry-run'))).toContain('--set upgrade.sideBySide=false');
  });

  it('rolls back to what it ran when the new pods can never start, and tells root why', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([[rolledOut('3', PULLING, false)], [rolledOut('4', READY, true)]]);
    expect(await upgrade(root, kube)).toBe(false);
    expect(helmRan(kube.ran)).toEqual(['helm upgrade', 'helm rollback']);
    expect(root.told.at(-1)).toMatchObject({ status: 'failed', detail: withWhy(UPGRADE_WORDS.rolledBack('new222', 'old111'), `${UPGRADING}: pod-3: ImagePullBackOff`) });
  });

  it('says the rollback did not finish either, and why', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([[rolledOut('3', PULLING, false)]], ['helm rollback']);
    expect(await upgrade(root, kube)).toBe(false);
    expect(root.told.at(-1)).toMatchObject({ status: 'failed', detail: withWhy(UPGRADE_WORDS.notRolledBack('new222', 'old111'), `${UPGRADING}: pod-3: ImagePullBackOff; rolling back: helm rollback ended with 1: refused`) });
  });

  it('keeps a failed upgrade that moved the data forward, since what it ran before cannot run that data', async () => {
    const root = rootReleasing({ dataVersion: 1 });
    const kube = upgradingCluster([[rolledOut('3', PULLING, false)]]);
    expect(await upgrade(root, kube)).toBe(false);
    expect(helmRan(kube.ran)).toEqual(['helm upgrade']);
    expect(root.told.at(-1)).toMatchObject({ status: 'failed', detail: withWhy(UPGRADE_WORDS.keptForData('new222', 'old111', 1), `${UPGRADING}: pod-3: ImagePullBackOff`), dataVersion: 1 });
  });

  it('changes nothing for an image named by something that is not a digest', async () => {
    const root = rootReleasing({ digest: 'latest' });
    const kube = upgradingCluster([]);
    expect(await upgrade(root, kube)).toBe(false);
    expect(kube.ran).toEqual(['kubectl get pod luno-self-upgrade-a-x7k2p -n nowrinkles -o json', 'kubectl get jobs -n nowrinkles -o json']);
    expect(root.told.at(-1)).toMatchObject({ status: 'failed', detail: UPGRADE_WORDS.notADigest('latest', 'new222') });
  });
});

describe('a check-in that ends before it finishes its upgrade', () => {
  const MARK = 'koala.app/upgrading';
  const OWN_MARK = `kubectl annotate job luno-self-upgrade-a -n nowrinkles --overwrite ${MARK}=old111 new222`;
  const OWN_UNMARK = `kubectl annotate job luno-self-upgrade-a -n nowrinkles ${MARK}-`;

  it('marks its own Job with the upgrade while it makes it, and unmarks it once root has heard how it ended', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]]);
    expect(await upgrade(root, kube)).toBe(true);
    const marking = kube.ran.filter((line) => line.startsWith('kubectl annotate'));
    expect(marking).toEqual([OWN_MARK, OWN_UNMARK]);
    expect(kube.ran.indexOf(OWN_MARK)).toBeLessThan(kube.ran.findIndex((line) => line.startsWith('helm upgrade')));
  });

  it('tells root the upgrade stopped, with why, when an error of its own ends it after it said it was upgrading', async () => {
    const root = rootReleasing({}, () => new Response('gone', { status: 404 }));
    const kube = upgradingCluster([]);
    expect(await upgrade(root, kube)).toBe(false);
    expect(root.told.map(({ status, detail }) => ({ status, detail }))).toEqual([
      { status: 'installing', detail: UPGRADING },
      { status: 'failed', detail: withWhy(UPGRADE_WORDS.stopped('old111', 'new222'), 'root\'s chart for new222 could not be downloaded (404)') },
    ]);
    expect(kube.ran.filter((line) => line.startsWith('kubectl annotate'))).toEqual([OWN_MARK, OWN_UNMARK]);
  });

  const FAILED_MARK = 'koala.app/upgrade-failed';
  const dead = () => checkInJob('luno-self-upgrade-old', '2026-12-06T13:00:00Z', false, { [MARK]: 'old111 new222' });
  const own = () => checkInJob('luno-self-upgrade-a', '2026-12-06T14:00:00Z', true);

  it('tells root an earlier check-in stopped before it finished its upgrade, naming it, and leaves that release untried', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([], [], '', [dead(), own()]);
    expect(await upgrade(root, kube)).toBe(true);
    expect(root.told.map(({ status, detail }) => ({ status, detail }))).toEqual([
      { status: 'failed', detail: UPGRADE_WORDS.endedUnfinished('old111', 'new222', 'luno-self-upgrade-old') },
    ]);
    expect(helmRan(kube.ran)).toEqual([]);
    expect(kube.ran).toContain(`kubectl annotate job luno-self-upgrade-old -n nowrinkles ${MARK}-`);
    expect(kube.ran.find((line) => line.startsWith('kubectl annotate cronjob'))).toMatch(new RegExp(`^kubectl annotate cronjob luno-self-upgrade -n nowrinkles --overwrite ${FAILED_MARK}=new222 \\d{4}-\\d{2}-\\d{2}T`));
  });

  it('leaves a release whose upgrade died untried at later check-ins, saying nothing more to root', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([], [], '', [own()], undefined, { [FAILED_MARK]: 'new222 2026-12-06T13:30:00.000Z' });
    expect(await upgrade(root, kube)).toBe(true);
    expect(root.told).toEqual([]);
    expect(helmRan(kube.ran)).toEqual([]);
  });

  it('tries that release again once the person asks for an update after it died', async () => {
    const root = rootReleasing({ askedAt: '2026-12-06T15:00:00.000Z' });
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]], [], '', [own()], undefined, { [FAILED_MARK]: 'new222 2026-12-06T13:30:00.000Z' });
    expect(await upgrade(root, kube)).toBe(true);
    expect(helmRan(kube.ran)).toEqual(['helm upgrade']);
  });

  it('tries a newer release than the one whose upgrade died', async () => {
    const root = rootReleasing({ imageTag: 'new333' });
    const kube = upgradingCluster([[rolledOut('3', STARTING, false), rolledOut('3', READY, true)]], [], '', [dead(), own()]);
    expect(await upgrade(root, kube)).toBe(true);
    expect(root.told.map(({ status, detail }) => ({ status, detail }))).toEqual([
      { status: 'failed', detail: UPGRADE_WORDS.endedUnfinished('old111', 'new222', 'luno-self-upgrade-old') },
      { status: 'installing', detail: UPGRADE_WORDS.upgrading('old111', 'new333') },
      { status: 'installing', detail: UPGRADE_WORDS.upgraded('new333') },
    ]);
  });

  it('only clears an earlier check-in\'s mark when the release it was upgrading to already runs, since that upgrade landed', async () => {
    const root = rootReleasing();
    const kube = upgradingCluster([], [], '', [
      checkInJob('luno-self-upgrade-old', '2026-12-06T13:00:00Z', false, { [MARK]: 'old111 new222' }),
      checkInJob('luno-self-upgrade-a', '2026-12-06T14:00:00Z', true),
    ]);
    expect(await upgrade(root, kube, 0, 'new222')).toBe(true);
    expect(root.told.map(({ status, detail }) => ({ status, detail }))).toEqual([{ status: 'installing', detail: UPGRADE_WORDS.running('new222') }]);
    expect(kube.ran).toContain(`kubectl annotate job luno-self-upgrade-old -n nowrinkles ${MARK}-`);
  });
});
