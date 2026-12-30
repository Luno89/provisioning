import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hotfixFromRecord, ledgerMessage, LEDGER_FILES, LOWER_STEPS, voidedBy, voidedResults, voidSaid, RUN_LOG_FILES, SHIP_LEDGER_FILES, newestReleasable, releaseRefusal, RUNNERS, shippedByRecord, SOAK_STEPS, soakedThrough, soakRun } from './gates.js';
import { argsOfStep, failedFilesDuring, scriptReaders, bookingHooks, readByGather, readersOf, suiteMeasuring, failedDuring, failedThrough, ranInOrder, failuresSaid, lowerFailures, passedUnchanged, scopeOfStep, scopeSaid, shortName, stepBases, stoppedBy, type GateStep, type StepPassed, type StepPlacing, type StepScope, type SuitePlacing, GATED_STEPS, vmSuiteRefusal, checksToRun, E2E_STEPS, unmetNeeds, shipRun, stepFailed, changedBesidesLedger, HOTFIX_STEPS, productionVulnerabilities, takeNowLines, judgeVulnerabilities, compareVersions, fixOf, waitingLines, ignoredRefusal, leaksRefusal, NO_COMMIT, nextVersion, pushedRange, onlyLedger, pushRefusal, RELEASE_SIGNERS, RELEASE_STEPS, SHIP_STEPS, checkedThrough, stillToRun, roundsOf, suitesBeside, roundEntriesOf, roundsSaid, nextInWorld, WORLD_A, installerSigners, pinnedSigners, signerFingerprints, signingKeyProblem, TAG_SIGNATURE, tagMessage, unsignedTagRefusal } from './gates.js';
import { mergeChecked, VM_SUITES, vmStepsToRun } from './vm-rounds.js';
import { memoryForSuite, memoryOfRound, startedByGate, suiteStart } from './gates.js';
import { KOALA_MACHINE_MB, LAB_ROOT_MB, MESH_MACHINE_MB, OTHER_MACHINE_MB } from './vm-memory.js';

const shipped = { at: '2026-10-24T01:00:00.000Z', steps: [] };
const released = (version: string) => ({ ...shipped, version, previous: 'v2026.10.23' });

describe('what a push may carry', () => {
  it('lets main take a commit that shipped, or a ledger-only commit on top of one', () => {
    expect(pushRefusal('refs/heads/main', { record: { commit: 'a', shipped }, onlyLedgerSinceParent: false })).toBeUndefined();
    expect(pushRefusal('refs/heads/main', { parent: { commit: 'a', shipped }, onlyLedgerSinceParent: true })).toBeUndefined();
  });

  it('refuses main a commit that never shipped, even on top of one that did', () => {
    expect(pushRefusal('refs/heads/main', { onlyLedgerSinceParent: false })).toMatch(/npm run ship/);
    expect(pushRefusal('refs/heads/main', { parent: { commit: 'a', shipped }, onlyLedgerSinceParent: false })).toMatch(/npm run ship/);
  });

  it('lets a release tag through only for the commit released under that very name', () => {
    expect(pushRefusal('refs/tags/v2026.10.24', { record: { commit: 'a', shipped, released: released('v2026.10.24') }, onlyLedgerSinceParent: false })).toBeUndefined();
    expect(pushRefusal('refs/tags/v2026.10.24', { record: { commit: 'a', shipped }, onlyLedgerSinceParent: false })).toMatch(/npm run release/);
    expect(pushRefusal('refs/tags/v2026.10.24', { record: { commit: 'a', shipped, released: released('v2026.10.25') }, onlyLedgerSinceParent: false })).toMatch(/npm run release/);
  });

  it('refuses anything that carries a file .gitignore lists, naming it', () => {
    expect(ignoredRefusal([])).toBeUndefined();
    expect(ignoredRefusal(['apps/backend/data/.infisical-encryption-key'])).toMatch(/a file \.gitignore lists.*apps\/backend\/data\/\.infisical-encryption-key\. Untrack/);
    const many = Array.from({ length: 12 }, (_, n) => `node_modules/p${n}.js`);
    expect(ignoredRefusal(many)).toMatch(/12 files .*node_modules\/p9\.js and 2 more\./);
  });

  it('scans only what a push adds: since what the remote has, or everything no remote branch has for a new one', () => {
    expect(pushedRange('aaa', 'bbb')).toBe('aaa..bbb');
    expect(pushedRange(NO_COMMIT, 'bbb')).toBe('bbb --not --remotes=origin');
    expect(pushedRange(undefined, 'bbb')).toBe('bbb --not --remotes=origin');
  });

  it('refuses what Gitleaks finds, and says how to let a made-up test value through', () => {
    expect(leaksRefusal(undefined)).toBeUndefined();
    expect(leaksRefusal('Finding: password = "REDACTED"')).toMatch(/Finding: password = "REDACTED"[\s\S]*\.gitleaksignore/);
  });

  it('leaves any other branch to the typecheck', () => {
    expect(pushRefusal('refs/heads/email', { onlyLedgerSinceParent: false })).toBeUndefined();
  });
});

describe('what a measured live suite measures', () => {
  it('measures the dev stack and its pages for the suites that run against it, and nothing when the run is not measured', () => {
    for (const script of ['test:checks-live', 'test:v1-live', 'test:odoo-release-live', 'test:collaborators-live', 'test:sharing-live']) expect(suiteMeasuring(script, { COUPLING_LIVE: '1' })).toEqual({ devStack: true });
    expect(suiteMeasuring('test:v1-live', {})).toEqual({ off: true });
  });

  it('runs a suite with Koala of its own, in VMs or containers, unmeasured, saying so, rather than refusing it for a dev stack it never uses', () => {
    for (const step of [...RELEASE_STEPS, ...E2E_STEPS.filter((one) => one.script === 'test:browser-live')]) {
      expect(suiteMeasuring(step.script, { COUPLING_LIVE: '1' })).toEqual({ unmeasured: `${step.script.slice('test:'.length)} runs Koala in VMs or containers of its own, whose processes are not measured, so it keeps no proof of what it runs` });
    }
  });
});

describe('naming a release', () => {
  it('is the day, then the day with a count once the day has one', () => {
    expect(nextVersion('2026-10-24T03:00:00.000Z', ['v2026.10.23'])).toBe('v2026.10.24');
    expect(nextVersion('2026-10-24', ['v2026.10.24'])).toBe('v2026.10.24-2');
    expect(nextVersion('2026-10-24', ['v2026.10.24', 'v2026.10.24-2'])).toBe('v2026.10.24-3');
  });
});

describe('a checkout that has moved', () => {
  it('counts every change but the live ledger, renames by where they went', () => {
    expect(changedBesidesLedger(' M tests/LAST-PASSED.md\n M tests/last-passed.json\n')).toEqual([]);
    expect(changedBesidesLedger(' M tests/LAST-PASSED.md\n?? scratch.txt\nR  a.ts -> b.ts\n')).toEqual(['scratch.txt', 'b.ts']);
  });

  it('knows a commit that changed only the ledger', () => {
    expect(onlyLedger(['tests/LAST-PASSED.md', 'tests/last-passed.json'])).toBe(true);
    expect(onlyLedger(['tests/LAST-PASSED.md', 'CLAUDE.md'])).toBe(false);
    expect(onlyLedger([])).toBe(false);
  });
});

describe('the gates', () => {
  it('run every step through an npm script once, the rehearsal last', () => {
    const scripts = GATED_STEPS.map((step) => step.script);
    expect(new Set(scripts).size).toBe(scripts.length);
    scripts.push(...HOTFIX_STEPS.map((step) => step.script));
    expect(RELEASE_STEPS.at(-1)?.script).toBe('test:release-live');
    const defined = Object.keys((JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts);
    expect(scripts.filter((script) => !defined.includes(script))).toEqual([]);
  });

  it('run the suites that prove the dev stack itself first in the soak, which starts that stack fresh, apart from the VM suites that build a world of their own', () => {
    const shipped = E2E_STEPS.map((step) => step.script);
    const released = RELEASE_STEPS.map((step) => step.script);
    for (const devSuite of ['test:odoo-release-live']) {
      expect(shipped).toContain(devSuite);
      expect(released).not.toContain(devSuite);
    }
  });

  it('prove a chat reading its attachment through the engine worker at the integration layer, rather than in a live suite of its own', () => {
    expect(GATED_STEPS.map((step) => step.script)).not.toContain('test:files-live');
  });

  it('prove the GPUs once, in v1-live, which deploys on them through the browser, rather than again in a suite of their own', () => {
    expect(SOAK_STEPS.map((step) => step.script)).toContain('test:v1-live');
    expect(GATED_STEPS.map((step) => step.script)).not.toContain('test:gpu-live');
  });

  it('run the Odoo release flow once, with what was made in the live app brought into git, rather than the whole flow twice', () => {
    const scripts = GATED_STEPS.map((step) => step.script);
    expect(scripts.filter((script) => script.startsWith('test:odoo-'))).toEqual(['test:odoo-release-live']);
  });

  it('prove an app\'s generated sign-in against the real app at the container layer, rather than in a live suite of its own', () => {
    expect(GATED_STEPS.map((step) => step.script)).not.toContain('test:app-sign-in-live');
    expect(existsSync(new URL('../../apps/backend/src/activities/hermes-sign-in.container.test.ts', import.meta.url))).toBe(true);
  });

  it('prove root\'s mail server signs what it sends and refuses to relay at the container layer, rather than in a live suite of its own', () => {
    expect(GATED_STEPS.map((step) => step.script)).not.toContain('test:mail-live');
    expect(existsSync(new URL('../../apps/backend/src/platform/services/MailService.container.test.ts', import.meta.url))).toBe(true);
  });

  it('hold OVHcloud\'s real Public Cloud to its fake\'s contract by hand alone, never in ship, the soak or the dependency layer', () => {
    expect(GATED_STEPS.map((step) => step.script)).not.toContain('test:ovh-live');
    expect(existsSync(new URL('../ovh-live.ts', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../../apps/backend/src/infrastructure/services/backup/OvhObjectStorage.dependency.test.ts', import.meta.url))).toBe(false);
  });

  it('deploy a Radiance model and drive Antigravity on this machine by hand alone, never in ship or the soak', () => {
    expect(GATED_STEPS.map((step) => step.script)).not.toContain('test:radiance-agy-live');
    expect(existsSync(new URL('../radiance-agy-live.ts', import.meta.url))).toBe(true);
  });

  it('prove sign-in across separate processes before main, not only at release', () => {
    const shipped = SHIP_STEPS.map((step) => step.script);
    expect(shipped).toContain('test:integration:coupled');
    expect(existsSync(new URL('../../apps/backend/src/instances/sign-in-across.integration.test.ts', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../../apps/backend/src/models/openrouter-connect.integration.test.ts', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../../apps/backend/src/accounts/account-hardening.integration.test.ts', import.meta.url))).toBe(true);
  });

  it('fetch and check the pinned binaries before the tiers, touching nothing else setup does', () => {
    expect(SHIP_STEPS[0]?.script).toBe('setup:binaries');
    const scripts = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['setup:binaries']).toBe('bash scripts/setup-binaries.sh');
    const binaries = readFileSync(new URL('../../scripts/setup-binaries.sh', import.meta.url), 'utf8');
    expect(binaries).not.toMatch(/\.env|npm ci|cdktf|docker info/);
    expect(binaries.match(/.*bin\/terraform -version.*/g)).toEqual([expect.stringContaining('CHECKPOINT_DISABLE=1 ./bin/terraform -version')]);
    expect(readFileSync(new URL('../../scripts/setup.sh', import.meta.url), 'utf8')).toContain('bash scripts/setup-binaries.sh');
  });

  it('prove v1 end to end in the soak, before a release is cut, and not before main', () => {
    expect(SOAK_STEPS.map((step) => step.script)).toContain('test:v1-live');
    expect(SHIP_STEPS.map((step) => step.script)).not.toContain('test:v1-live');
  });

  it('leave no shared model occupying a GPU while no soak suite declares needing one, and run the Odoo story on a scripted model', () => {
    expect(unmetNeeds(SOAK_STEPS)).toBeUndefined();
    expect(SOAK_STEPS.filter((step) => step.needs?.includes('model'))).toEqual([]);
    expect(SOAK_STEPS.filter((step) => step.provides?.includes('model'))).toEqual([]);
    expect(SOAK_STEPS.find((step) => step.script === 'test:odoo-release-live')?.needs).toBeUndefined();
  });

  it('refuse a run in which a step comes before what provides what it needs, naming both', () => {
    const odoo = { name: 'an Odoo release', script: 'test:odoo-release-live', needs: ['model'] };
    const model = { name: 'the shared model', script: 'test:model-live', provides: ['model'] };
    expect(unmetNeeds([odoo, model])).toBe('an Odoo release (npm run test:odoo-release-live) needs the model, which no step before it provides: the shared model provides it');
    expect(unmetNeeds([odoo])).toBe('an Odoo release (npm run test:odoo-release-live) needs the model, which no step before it provides, and no step provides it');
    expect(unmetNeeds([model, odoo])).toBeUndefined();
  });
});

describe('a hotfix', () => {
  const hotfix = { ...shipped, hotfix: true as const };

  it('reaches main and is tagged like any release, on a record that says it skipped the gates', () => {
    expect(pushRefusal('refs/heads/main', { record: { commit: 'a', shipped: hotfix }, onlyLedgerSinceParent: false })).toBeUndefined();
    expect(pushRefusal('refs/tags/v2026.10.24-2', { record: { commit: 'a', shipped: hotfix, released: { ...released('v2026.10.24-2'), hotfix: true } }, onlyLedgerSinceParent: false })).toBeUndefined();
  });

  it('says so in its tag, which the Release workflow accepts as it accepts a gated one', () => {
    const steps = [{ name: 'typecheck', script: 'typecheck', minutes: 0.4 }];
    const fixed = tagMessage('v2026.10.24-2', 'abcdef0123456789', 'v2026.10.24', steps, true);
    const gated = tagMessage('v2026.10.24', 'abcdef0123456789', 'v2026.10.23', [{ name: 'the release rehearsal', script: 'test:release-live', minutes: 60 }], false);
    expect(fixed).toBe('v2026.10.24-2\n\nHotfix released from abcdef012345 after v2026.10.24 without the gates: typecheck and the image build.');
    expect(gated).toBe('v2026.10.24\n\nShipped and released from abcdef012345 after v2026.10.23: release-live.');
    expect([fixed, gated].every((message) => TAG_SIGNATURE.test(message))).toBe(true);
    const workflow = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');
    expect(workflow).toContain(`grep -qE '${TAG_SIGNATURE.source}'`);
  });
});

describe('the key a release is signed with', () => {
  const key = '/home/someone/.ssh/koala-release';
  const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGs4bWFkZXVwLWtleS1mb3ItYS10ZXN0LW9ubHk= someone@box\n';

  it('is one the release before it trusts, whatever its comment says', () => {
    expect(signingKeyProblem(key, publicKey, 'v2026.10.30', '# who signs releases\nkoala-release namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGs4bWFkZXVwLWtleS1mb3ItYS10ZXN0LW9ubHk= release key\n', '')).toBeUndefined();
  });

  it('is trusted when verify-release.sh pins it, though the release before it does not name it', () => {
    expect(signingKeyProblem(key, publicKey, 'v2026.10.30', 'koala-release namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIObarGAxlMDfBDgERS4QqqG0x32NMulymqMcMekO6B6D old\n', 'pinned namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGs4bWFkZXVwLWtleS1mb3ItYS10ZXN0LW9ubHk= pinned\n')).toBeUndefined();
  });

  it('is refused before the suites run when it is missing or neither the release before it nor verify-release.sh trusts it', () => {
    expect(signingKeyProblem(key, undefined, 'v2026.10.30', 'koala-release ssh-ed25519 AAAA', '')).toContain(`there is no release key at ${key}`);
    expect(signingKeyProblem(key, publicKey, 'v2026.10.30', undefined, '')).toContain(`is not in v2026.10.30's ${RELEASE_SIGNERS}`);
    expect(signingKeyProblem(key, publicKey, 'v2026.10.30', '# koala-release namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGs4bWFkZXVwLWtleS1mb3ItYS10ZXN0LW9ubHk=\n', '# pinned ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGs4bWFkZXVwLWtleS1mb3ItYS10ZXN0LW9ubHk=\n')).toContain('nor pinned in scripts/root-node/verify-release.sh');
  });

  it('refuses to push a tag that does not verify, and names why', () => {
    expect(unsignedTagRefusal('v2026.10.25', undefined)).toBeUndefined();
    expect(unsignedTagRefusal('v2026.10.25', 'v2026.10.25 is not signed by a key in scripts/root-node/release-signers')).toBe('root would refuse v2026.10.25: v2026.10.25 is not signed by a key in scripts/root-node/release-signers. `npm run release` signs the tag with your release key.');
  });

  it('is checked by both GitHub workflows against the release before the tag, never the tag\'s own commit or a branch', () => {
    for (const name of ['release.yml', 'dependency-image.yml']) {
      const workflow = readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8');
      expect(workflow).toContain('bash scripts/root-node/verify-release.sh after . ');
      expect(workflow).not.toContain('allowedSignersFile');
      expect(workflow).not.toContain('origin/main');
    }
  });

  it('is fingerprinted as ssh-keygen does', () => {
    expect(signerFingerprints('# a comment ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGs4bWFkZXVwLWtleS1mb3ItYS10ZXN0LW9ubHk=\nkoala-release namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIObarGAxlMDfBDgERS4QqqG0x32NMulymqMcMekO6B6D release key\n'))
      .toEqual(['SHA256:KZVUsqr7MAHyZytVVIw9KgX8LJx2fVQHVvh/ctp6d+M']);
  });

  it('pins koala-release and koala-release-2 in verify-release.sh, the same keys install-root.sh pins', () => {
    const verifier = readFileSync(new URL('../../scripts/root-node/verify-release.sh', import.meta.url), 'utf8');
    const installer = readFileSync(new URL('../../scripts/root-node/install-root.sh', import.meta.url), 'utf8');
    expect(signerFingerprints(pinnedSigners(verifier))).toEqual(['SHA256:KZVUsqr7MAHyZytVVIw9KgX8LJx2fVQHVvh/ctp6d+M', 'SHA256:tRX6dJFQ0OlBZ7J3fjvu5POPZh6uCVDxb9P6LwntfAk']);
    expect(installerSigners(installer)).toEqual(signerFingerprints(pinnedSigners(verifier)));
  });

  it('is what install-root.sh trusts: exactly the keys scripts/root-node/release-signers names', () => {
    const installer = readFileSync(new URL('../../scripts/root-node/install-root.sh', import.meta.url), 'utf8');
    const signers = readFileSync(new URL(`../../${RELEASE_SIGNERS}`, import.meta.url), 'utf8');
    expect(installerSigners(installer)).toEqual(signerFingerprints(signers));
    expect(installerSigners(installer).length).toBeGreaterThan(0);
  });
});

describe('known vulnerabilities before ship', () => {
  const report = { results: [{ packages: [
    { package: { name: 'axios', version: '1.18.1' }, vulnerabilities: [{ id: 'GHSA-aaaa', affected: [{ package: { name: 'axios' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '1.18.3' }] }] }, { package: { name: 'other' }, ranges: [{ events: [{ fixed: '9.0.0' }] }] }] }] },
    { package: { name: 'vite', version: '8.0.16' }, dependency_groups: ['dev'], vulnerabilities: [{ id: 'GHSA-bbbb' }] },
    { package: { name: 'clean', version: '1.0.0' }, vulnerabilities: [] },
  ] }] };
  const axios = { id: 'GHSA-aaaa', name: 'axios', version: '1.18.1', fixed: ['1.18.3'] };
  const now = new Date('2026-10-28T12:00:00Z');

  it('counts what Koala runs, never a tool only its development uses, with the fixes for that package', () => {
    expect(productionVulnerabilities(report)).toEqual([axios]);
    expect(productionVulnerabilities({})).toEqual([]);
  });

  it('takes the lowest fix above the version in use, comparing versions by number', () => {
    expect(compareVersions('1.6.10', '1.6.8')).toBeGreaterThan(0);
    expect(compareVersions('2.8.7', '2.8.7')).toBe(0);
    expect(fixOf({ ...axios, version: '1.6.7', fixed: ['1.6.10', '1.0.0', '1.6.8'] })).toBe('1.6.8');
    expect(fixOf({ ...axios, fixed: [] })).toBeUndefined();
  });

  it('lets a fix younger than two weeks wait, naming the day it can be taken', () => {
    const { due, waiting } = judgeVulnerabilities([axios], () => '2026-10-28T08:00:00Z', now);
    expect(due).toEqual([]);
    expect(waitingLines(waiting)).toEqual(['axios@1.18.1: https://osv.dev/GHSA-aaaa, fixed in 1.18.3, which can be taken on 2026-11-11']);
    expect(takeNowLines(due)).toEqual([]);
  });

  it('names what can be taken now and how, once the fix is two weeks old, when there is none, or when its date cannot be read, refusing nothing', () => {
    const aged = judgeVulnerabilities([axios], () => '2026-10-10T00:00:00Z', now);
    expect(aged.waiting).toEqual([]);
    expect(takeNowLines(aged.due)).toEqual(['axios@1.18.1: https://osv.dev/GHSA-aaaa (fixed in 1.18.3, published 2026-10-10): npm run deps:update -- axios']);
    expect(takeNowLines(judgeVulnerabilities([{ ...axios, fixed: [] }], () => undefined, now).due)[0]).toMatch(/no fixed version yet/);
    expect(takeNowLines(judgeVulnerabilities([axios], () => undefined, now).due)[0]).toMatch(/could not be read/);
  });
});


describe('checking a release before tagging it', () => {
  const passed = (script: string) => ({ name: script, script, minutes: 1 });

  it('counts the steps passed for this commit, or for its parent when only the ledger moved', () => {
    expect(checkedThrough({ record: { commit: 'b', checked: [passed('test:mail-live')] }, onlyLedgerSinceParent: false }).map((step) => step.script)).toEqual(['test:mail-live']);
    expect(checkedThrough({ parent: { commit: 'a', checked: [passed('test:restore-live')] }, onlyLedgerSinceParent: true }).map((step) => step.script)).toEqual(['test:restore-live']);
    expect(checkedThrough({ parent: { commit: 'a', checked: [passed('test:restore-live')] }, onlyLedgerSinceParent: false })).toEqual([]);
  });

  it('soaks a commit by first running the merge lane\'s steps it has not passed, then the live suites, then the VM suites, so one command gives every failure', () => {
    const lowerScripts = ['setup:binaries', 'test:unit', 'lint', 'test:integration:coupled', 'test:coupling'];
    expect(soakRun([]).lower.map((step) => step.script)).toEqual(lowerScripts);
    expect(soakRun([]).live).toEqual(E2E_STEPS);
    expect(soakRun([]).vm).toEqual(RELEASE_STEPS);
    const run = soakRun([passed('lint'), passed('test:unit'), passed('test:mesh-live'), passed('test:v1-live')]);
    expect(run.lower.map((step) => step.script)).toEqual(['setup:binaries', 'test:integration:coupled', 'test:coupling']);
    expect(run.live.map((step) => step.script)).not.toContain('test:v1-live');
    expect(run.vm.map((step) => step.script)).not.toContain('test:mesh-live');
    expect(soakRun([]).lower).toEqual(SHIP_STEPS);
  });

  it('counts a soak for this commit, or for its parent when only the ledger moved', () => {
    const soaked = { at: '2026-12-15T01:00:00.000Z', steps: [] };
    expect(soakedThrough({ record: { commit: 'b', soaked }, onlyLedgerSinceParent: false })).toEqual(soaked);
    expect(soakedThrough({ parent: { commit: 'a', soaked }, onlyLedgerSinceParent: true })).toEqual(soaked);
    expect(soakedThrough({ parent: { commit: 'a', soaked }, onlyLedgerSinceParent: false })).toBeUndefined();
    expect(soakedThrough({ record: { commit: 'b', shipped }, onlyLedgerSinceParent: false })).toBeUndefined();
  });

  it('keeps each step\'s pass with what it ran, and its failure until it passes, for ship and the release alike', () => {
    const written: { kept: string[]; failed: string[] }[] = [];
    const book = { kept: [passed('lint')], failed: [{ name: 'unit', script: 'test:unit', at: 'x', why: ['broke'] }] };
    const scope: StepScope = { ran: 'reaching', since: 'b'.repeat(40), files: 2, of: 9 };
    const hooks = bookingHooks(book, { 'test:integration:coupled': scope }, (now) => { written.push({ kept: now.kept.map((step) => step.script), failed: now.failed.map((step) => step.script) }); });
    hooks.onPass(passed('test:integration:coupled'));
    hooks.onFail({ name: 'coupling', script: 'test:coupling', at: 'x', why: [] });
    hooks.onPass(passed('test:unit'));
    expect(book.kept.find((step) => step.script === 'test:integration:coupled')).toEqual({ ...passed('test:integration:coupled'), scope });
    expect(written).toEqual([
      { kept: ['lint', 'test:integration:coupled'], failed: ['test:unit'] },
      { kept: ['lint', 'test:integration:coupled'], failed: ['test:unit', 'test:coupling'] },
      { kept: ['lint', 'test:integration:coupled', 'test:unit'], failed: ['test:coupling'] },
    ]);
  });

  it('runs only the steps not yet passed', () => {
    const left = stillToRun(RELEASE_STEPS, [passed('test:root-metrics-live'), passed('test:restore-live')]).map((step) => step.script);
    expect(left).not.toContain('test:root-metrics-live');
    expect(left).not.toContain('test:restore-live');
    expect(left).toHaveLength(RELEASE_STEPS.length - 2);
  });

  it('packs steps into rounds by memory, the biggest first, and runs a step marked alone by itself', () => {
    const rounds = roundsOf([
      { id: 'restore', memoryMB: 28672 }, { id: 'mesh', memoryMB: 15360 }, { id: 'routing', memoryMB: 12288 },
      { id: 'k3d', memoryMB: 4096, alone: true as const }, { id: 'mail', memoryMB: 512 },
    ], 30000).map((round) => round.map((item) => item.id));
    expect(rounds).toEqual([['k3d'], ['restore', 'mail'], ['mesh', 'routing']]);
  });

  it('puts no more in a round than there is disk room for side by side, however much memory is free', () => {
    const items = [{ id: 'restore', memoryMB: 28672 }, { id: 'mesh', memoryMB: 15360 }, { id: 'mail', memoryMB: 512 }];
    expect(roundsOf(items, 60000, 1).map((round) => round.map((item) => item.id))).toEqual([['restore'], ['mesh'], ['mail']]);
    expect(roundsOf(items, 60000, 2).map((round) => round.map((item) => item.id))).toEqual([['restore', 'mesh'], ['mail']]);
  });

  it('counts how many suites the disk has room for side by side, and one when it has room for none so the room check is what refuses', () => {
    expect(suitesBeside(131.7 * 1024 ** 3, 120 * 1024 ** 3)).toBe(1);
    expect(suitesBeside(250 * 1024 ** 3, 120 * 1024 ** 3)).toBe(2);
    expect(suitesBeside(90 * 1024 ** 3, 120 * 1024 ** 3)).toBe(1);
  });

  it('gives every release step a memory size, so none is packed as free', () => {
    expect(RELEASE_STEPS.filter((step) => !step.memoryMB).map((step) => step.script)).toEqual([]);
  });

  it('asks for each VM suite what the VMs it has running at once are given: instance-live lets the owner\'s machine go before it boots the leaving person\'s', () => {
    const asked = Object.fromEntries(RELEASE_STEPS.map((step) => [shortName(step.script), step.memoryMB]));
    expect(asked).toEqual({
      'mesh-live': LAB_ROOT_MB + KOALA_MACHINE_MB + MESH_MACHINE_MB + OTHER_MACHINE_MB,
      'routing-live': LAB_ROOT_MB + KOALA_MACHINE_MB,
      'root-metrics-live': LAB_ROOT_MB + KOALA_MACHINE_MB,
      'instance-live': LAB_ROOT_MB + KOALA_MACHINE_MB,
      'hardening-live': 2048,
      'restore-live': LAB_ROOT_MB * 2,
      'release-live': LAB_ROOT_MB + KOALA_MACHINE_MB,
    });
    expect([LAB_ROOT_MB, KOALA_MACHINE_MB, MESH_MACHINE_MB, OTHER_MACHINE_MB]).toEqual([12288, 20480, 6144, 2048]);
  });

  it('asks for a round what every suite beside another in it takes', () => {
    const [round] = roundsOf(roundEntriesOf(RELEASE_STEPS), 40960 + 2048);
    expect(memoryOfRound(round!)).toBe(40960 + 2048);
    expect(memoryOfRound([{ steps: [] }])).toBe(0);
  });

  it('asks for a suite started on its own what its VMs take, and nothing where it boots no world: one handed world A, a rehearsal going on from its candidate, or a suite with no VM', () => {
    expect(memoryForSuite('mesh-live', {}, [])).toBe(40960);
    expect(memoryForSuite('mesh-live', { KOALA_WORLD_A: '/tmp/world-a.json' }, [])).toBe(0);
    expect(memoryForSuite('release-live', {}, ['--keep'])).toBe(32768);
    expect(memoryForSuite('release-live', {}, ['--keep', '--from-candidate'])).toBe(0);
    expect(memoryForSuite('browser-live', {}, [])).toBe(0);
  });

  it('runs root-metrics-live among the VM suites, packed with the memory of world A it stands up when run alone: the lab root and the owner\'s machine VM', () => {
    expect(VM_SUITES.find((suite) => suite.script === 'root-metrics-live')).toEqual({ script: 'root-metrics-live', memoryMB: 12288 + KOALA_MACHINE_MB });
  });

  it('shares world A among mesh, routing, root-metrics and instance, in that order, instance last since it destroys the owner\'s Koala, and leaves release-live and restore-live a world each', () => {
    expect(RELEASE_STEPS.filter((step) => step.world === WORLD_A).map((step) => step.script)).toEqual(['test:mesh-live', 'test:routing-live', 'test:root-metrics-live', 'test:instance-live']);
    expect(RELEASE_STEPS.filter((step) => ['test:release-live', 'test:restore-live', 'test:hardening-live'].includes(step.script)).map((step) => step.world)).toEqual([undefined, undefined, undefined]);
  });

  it('makes world A\'s suites one round entry, in the world\'s order, as big as its biggest suite, and every other step an entry of its own', () => {
    const entries = roundEntriesOf(RELEASE_STEPS);
    const shared = entries.filter((entry) => entry.world === WORLD_A);
    expect(shared).toHaveLength(1);
    expect(shared[0]!.steps.map((step) => step.script)).toEqual(['test:mesh-live', 'test:routing-live', 'test:root-metrics-live', 'test:instance-live']);
    expect(shared[0]!.memoryMB).toBe(Math.max(...RELEASE_STEPS.filter((step) => step.world === WORLD_A).map((step) => step.memoryMB ?? 0)));
    expect(entries.filter((entry) => entry.world === undefined).map((entry) => entry.steps.map((step) => step.script))).toEqual([['test:hardening-live'], ['test:restore-live'], ['test:release-live']]);
  });

  it('builds world A once for only those of its suites still to run, kept in the world\'s order', () => {
    const left = stillToRun(RELEASE_STEPS, [passed('test:mesh-live'), passed('test:root-metrics-live'), passed('test:restore-live')]);
    const entries = roundEntriesOf(left);
    expect(entries.map((entry) => entry.steps.map((step) => step.script))).toEqual([['test:routing-live', 'test:instance-live'], ['test:hardening-live'], ['test:release-live']]);
    expect(entries[0]!.world).toBe(WORLD_A);
  });

  it('runs world A\'s suites one after another, and once one fails runs none after it on the world it left, naming that suite', () => {
    const entry = roundEntriesOf(RELEASE_STEPS).find((one) => one.world === WORLD_A)!;
    const [mesh, routing, metrics, instance] = entry.steps;
    expect(nextInWorld(entry, [])).toEqual({ step: mesh });
    expect(nextInWorld(entry, [{ step: mesh!, passed: true }])).toEqual({ step: routing });
    const done = [{ step: mesh!, passed: true }, { step: routing!, passed: false }];
    expect(nextInWorld(entry, done)).toEqual({ step: metrics, notRun: 'routing-live failed on world A before it, so world A is not as root-metrics-live expects' });
    expect(nextInWorld(entry, [...done, { step: metrics!, passed: false }])).toEqual({ step: instance, notRun: 'routing-live failed on world A before it, so world A is not as instance-live expects' });
    expect(nextInWorld(entry, [...done, { step: metrics!, passed: false }, { step: instance!, passed: false }])).toBeUndefined();
  });

  it('runs none of world A\'s suites when world A could not be built, saying why', () => {
    const entry = roundEntriesOf(RELEASE_STEPS).find((one) => one.world === WORLD_A)!;
    expect(nextInWorld(entry, [], 'root never answered')).toEqual({ step: entry.steps[0], notRun: 'world A could not be built: root never answered' });
  });

  it('says each round, a world\'s suites named in their order under the world', () => {
    expect(roundsSaid(roundsOf(roundEntriesOf(RELEASE_STEPS), 40960 + 2048))).toBe('world A (mesh-live, routing-live, root-metrics-live, instance-live) + hardening-live → release-live → restore-live');
  });

  it('packs world A\'s entry by memory beside the steps that fit with it', () => {
    const rounds = roundsOf(roundEntriesOf(RELEASE_STEPS), 40960 + 2048).map((round) => round.map((entry) => entry.steps.map((step) => step.script.replace(/^test:/, '')).join('+')));
    expect(rounds[0]).toEqual(['mesh-live+routing-live+root-metrics-live+instance-live', 'hardening-live']);
  });

  it('refuses placing another suite after one marked destroysWorld in the same world', () => {
    const killer = { name: 'instance', script: 'test:instance-live', world: WORLD_A, destroysWorld: true as const };
    const after = { name: 'routing', script: 'test:routing-live', world: WORLD_A };
    expect(() => roundEntriesOf([killer, after])).toThrow('routing-live cannot follow instance-live in world A, because instance-live destroys that world');
    expect(roundEntriesOf([after, killer])[0]!.steps).toEqual([after, killer]);
  });

  it('skips already-passed VM suites by default in vm-rounds unless --fresh is set, and merges newly passed steps without duplicates', () => {
    const mesh = { name: 'mesh', script: 'test:mesh-live' };
    const routing = { name: 'routing', script: 'test:routing-live' };
    expect(vmStepsToRun([mesh, routing], [passed('test:mesh-live')], false)).toEqual([routing]);
    expect(vmStepsToRun([mesh, routing], [passed('test:mesh-live')], true)).toEqual([mesh, routing]);
    expect(mergeChecked([passed('test:mesh-live'), passed('lint')], [{ name: 'mesh', script: 'test:mesh-live', minutes: 9 }, passed('test:routing-live')])).toEqual([
      passed('lint'),
      { name: 'mesh', script: 'test:mesh-live', minutes: 9 },
      passed('test:routing-live'),
    ]);
  });

  it('packs routing-live with the memory of its lab root and the owner\'s machine VM', () => {
    expect(VM_SUITES.find((suite) => suite.script === 'routing-live')).toEqual({ script: 'routing-live', memoryMB: 12288 + KOALA_MACHINE_MB });
  });
});

describe('which ship steps a run takes', () => {
  const steps = [{ name: 'unit', script: 'test:unit' }, { name: 'integration', script: 'test:integration:coupled' }, { name: 'coupling', script: 'test:coupling' }, { name: 'checks', script: 'test:checks-live' }];
  const passed = (script: string) => ({ name: script, script, minutes: 1 });

  it('takes every step not passed yet for this commit, in order', () => {
    expect(shipRun(steps, [passed('test:unit')], undefined, [])).toEqual({ steps: [steps[1], steps[2], steps[3]] });
    expect(shipRun(steps, steps.map((step) => passed(step.script)), undefined, [])).toEqual({ steps: [] });
  });

  it('runs one step named by its script with or without test:, again if it passed already', () => {
    expect(shipRun(steps, [passed('test:checks-live')], 'checks-live', [])).toEqual({ steps: [steps[3]] });
    expect(shipRun(steps, [], 'test:unit', [])).toEqual({ steps: [steps[0]] });
  });

  it('runs again what provides a dependency on the fresh stack whenever a step that needs it runs, even when the provider passed already', () => {
    const live = [{ name: 'model', script: 'test:model-live', provides: ['model'] }, { name: 'odoo', script: 'test:odoo-release-live', needs: ['model'] }, { name: 'checks', script: 'test:checks-live' }];
    expect(shipRun(live, [passed('test:model-live'), passed('test:checks-live')], undefined, [])).toEqual({ steps: [live[0], live[1]] });
    expect(shipRun(live, [passed('test:model-live'), passed('test:odoo-release-live')], undefined, [])).toEqual({ steps: [live[2]] });
  });

  it('refuses a step it does not know, naming the ones it does', () => {
    expect(shipRun(steps, [], 'nope', [])).toEqual({ refused: 'ship has no step nope; its steps are unit, integration:coupled, coupling, checks-live' });
  });

  it('runs the coupling rules alone only once the steps that gather what they judge ran on this commit, the live suites not among them', () => {
    expect(shipRun(steps, [passed('test:unit')], 'coupling', [])).toEqual({ refused: 'the coupling rules judge what the unit and integration tiers gathered on this commit, and integration:coupled has not run on it yet' });
    expect(shipRun(steps, [passed('test:unit'), passed('test:integration:coupled')], 'coupling', [])).toEqual({ steps: [steps[2]] });
  });

  it('runs the coupling rules over what a failed gather did gather, so their refusals join the one list of failures', () => {
    const gatherFailed = [{ name: 'gather', script: 'test:integration:coupled', at: 'x', why: ['apps/backend/src/a.integration.test.ts: failed'] }];
    expect(shipRun(steps, [passed('test:unit')], 'coupling', gatherFailed)).toEqual({ steps: [steps[2]] });
  });
});

describe('the order ship runs its steps in', () => {
  it('leaves the soak no live suite to run, and so no dev stack to build, once every live suite passed on this commit', () => {
    const passed = E2E_STEPS.map((step) => ({ name: step.name, script: step.script, minutes: 1 }));
    expect(soakRun(passed).live).toEqual([]);
    expect(soakRun(passed.slice(1)).live).toEqual([E2E_STEPS[0]]);
  });

  it('says a step that fails is this commit\'s test step, apart from provisioning the dev stack', () => {
    expect(stepFailed({ name: 'lint', script: 'lint' }, 2.5)).toBe('this commit failed its test step lint after 2.5 min (npm run lint); the dev stack is not what failed');
  });

  it('carries on past a failed step and ends with one list of every failure, each step with the tests and why it failed', () => {
    const failed = [
      { name: 'lint', script: 'lint', at: 'x', why: [] },
      { name: 'v1 in a browser', script: 'test:v1-live', at: 'x', why: ['tests/v1-live.ts: the wizard never offered vLLM', 'its run is kept in tests/.vm-logs/v1'] },
    ];
    expect(failuresSaid(failed, 'this commit ships')).toBe([
      '2 steps failed; each is still to pass before this commit ships:',
      '  ✗ lint (npm run lint): see its output above',
      '  ✗ v1 in a browser (npm run test:v1-live):',
      '      tests/v1-live.ts: the wizard never offered vLLM',
      '      its run is kept in tests/.vm-logs/v1',
    ].join('\n'));
    expect(failuresSaid(failed.slice(1), 'this commit soaks')).toMatch(/^1 step failed; each is still to pass before this commit soaks:\n/);
  });

  it('keeps a failure\'s error and where it was thrown under the test it failed', () => {
    const thrown = 'packages/environments/src/temporal/temporal.dependency.test.ts: Temporal > refuses a wipe scoped by an empty stamp: 9 FAILED_PRECONDITION: Namespace has invalid state: Deleted.\n    at add (packages/engine-core/src/temporal-setup.ts:154:50)';
    expect(failuresSaid([{ name: 'the integration tier', script: 'test:integration:coupled', at: 'x', why: [thrown] }], 'this commit ships')).toBe([
      '1 step failed; each is still to pass before this commit ships:',
      '  ✗ the integration tier (npm run test:integration:coupled):',
      '      packages/environments/src/temporal/temporal.dependency.test.ts: Temporal > refuses a wipe scoped by an empty stamp: 9 FAILED_PRECONDITION: Namespace has invalid state: Deleted.',
      '          at add (packages/engine-core/src/temporal-setup.ts:154:50)',
    ].join('\n'));
  });

  it('runs every step after one fails, and none after one whose failure leaves the rest meaningless', () => {
    const steps = SHIP_STEPS.slice(0, 3);
    const ran: string[] = [];
    const outcome = (failing: string) => (step: GateStep) => {
      ran.push(step.script);
      return step.script === failing ? { failed: { name: step.name, script: step.script, at: 'x', why: ['broke'] } } : { passed: { name: step.name, script: step.script, minutes: 1 } };
    };
    const carried = ranInOrder(steps, outcome('test:unit'));
    expect(ran).toEqual(['setup:binaries', 'test:unit', 'lint']);
    expect(carried).toEqual({ passed: [steps[0], steps[2]].map((step) => ({ name: step!.name, script: step!.script, minutes: 1 })), failed: [{ name: steps[1]!.name, script: 'test:unit', at: 'x', why: ['broke'] }] });
    ran.length = 0;
    const stopped = ranInOrder(steps, outcome('setup:binaries'));
    expect(ran).toEqual(['setup:binaries']);
    expect(stopped.stopped).toBe(stoppedBy(steps[0]!));
    ran.length = 0;
    const first = ranInOrder(steps, outcome('test:unit'), true);
    expect(ran).toEqual(['setup:binaries', 'test:unit']);
    expect(first.stopped).toBe('typecheck and the unit tier failed, and this run stops at its first failure');
  });

  it('names a failed step\'s tests by the failures the step recorded while it ran, each with why', () => {
    const before = { 'tests/v1-live.ts': [{ at: '2026-12-12T01:00:00.000Z', why: 'an old one' }] };
    const after = {
      'tests/v1-live.ts': [...before['tests/v1-live.ts'], { at: '2026-12-13T01:00:00.000Z', why: 'failed: the wizard never offered vLLM' }],
      'apps/backend/src/a.integration.test.ts': [{ at: '2026-12-13T01:00:00.000Z' }],
    };
    expect(failedDuring(before, after)).toEqual(['tests/v1-live.ts: failed: the wizard never offered vLLM', 'apps/backend/src/a.integration.test.ts: failed']);
    expect(failedDuring(after, after)).toEqual([]);
  });

  it('stops a run early only when a failed step leaves every later one meaningless, saying so', () => {
    const binaries = SHIP_STEPS.find((step) => step.script === 'setup:binaries')!;
    expect(binaries.stopsRun).toBe('every later step runs the pinned binaries it fetches');
    expect(SHIP_STEPS.filter((step) => step.stopsRun).map((step) => step.script)).toEqual(['setup:binaries']);
    expect(stoppedBy(binaries)).toBe('the pinned binaries, fetched and checked failed, and every later step runs the pinned binaries it fetches, so the run stops here');
  });

  it('run the soak through one runner, which the release check names too', () => {
    const scripts = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts.soak).toBe('tsx tests/soak.ts');
    expect(scripts['release:check']).toBe('npm run soak');
    expect(scripts['soak:schedule']).toBe('bash scripts/soak-schedule.sh install');
    expect(RUNNERS).toEqual(expect.arrayContaining(['tests/ship.ts', 'tests/soak.ts', 'tests/release.ts']));
  });

  it('keeps main to the merge lane, the tiers and the coupling rules alone, and puts every live and VM suite in the soak, the live suites first', () => {
    expect(SHIP_STEPS.map((step) => step.script)).toEqual(['setup:binaries', 'test:unit', 'lint', 'test:integration:coupled', 'test:coupling']);
    expect(SOAK_STEPS).toEqual([...E2E_STEPS, ...RELEASE_STEPS]);
    expect(SOAK_STEPS.every((step) => /^test:.+-live$/.test(step.script))).toBe(true);
    expect(GATED_STEPS).toEqual([...SHIP_STEPS, ...SOAK_STEPS]);
  });
});

describe('what a release is cut from', () => {
  const soaked = { at: '2026-12-15T01:00:00.000Z', steps: [] };
  const commit = 'c'.repeat(40);
  const newest = 'e'.repeat(40);

  it('signs a commit that shipped and soaked, or a ledger-only commit on top of one', () => {
    expect(releaseRefusal(commit, { record: { commit, shipped, soaked }, onlyLedgerSinceParent: false }, undefined)).toBeUndefined();
    expect(releaseRefusal(commit, { parent: { commit: 'a', shipped, soaked }, onlyLedgerSinceParent: true }, undefined)).toBeUndefined();
  });

  it('refuses a commit that has not shipped or has not soaked, naming the newest commit on main that did both and how to release it', () => {
    expect(releaseRefusal(commit, { record: { commit, shipped }, onlyLedgerSinceParent: false }, newest))
      .toBe(`${commit.slice(0, 12)} has not soaked, and a release is cut only from a commit that passed ship and the soak. The newest commit on main that did both is ${newest.slice(0, 12)}: npm run release -- --commit ${newest}`);
    expect(releaseRefusal(commit, { record: { commit, soaked }, onlyLedgerSinceParent: false }, newest)).toMatch(/^c{12} has not shipped, and a release/);
    expect(releaseRefusal(commit, { onlyLedgerSinceParent: false }, undefined))
      .toBe(`${commit.slice(0, 12)} has not shipped or soaked, and a release is cut only from a commit that passed ship and the soak. No commit on main has done both yet; the soak runs each night on the head of main`);
  });

  it('is the newest of main\'s commits, newest first, whose own record shipped and soaked', () => {
    expect(newestReleasable([
      { commit: 'x', record: { commit: 'x', shipped } },
      { commit: 'y' },
      { commit: 'z', record: { commit: 'z', shipped, soaked } },
      { commit: 'w', record: { commit: 'w', shipped, soaked } },
    ])).toBe('z');
    expect(newestReleasable([{ commit: 'x', record: { commit: 'x', soaked } }])).toBeUndefined();
  });
});

describe('which mechanics checks a run takes', () => {
  const all = ['a', 'b', 'c'];

  it('takes every check not passed yet on this commit, in their order', () => {
    expect(checksToRun(all, ['b'], [])).toEqual({ checks: ['a', 'c'] });
    expect(checksToRun(all, ['a', 'b', 'c'], [])).toEqual({ checks: [] });
  });

  it('runs the checks named, again if they passed already', () => {
    expect(checksToRun(all, ['b'], ['b', 'c'])).toEqual({ checks: ['b', 'c'] });
  });

  it('refuses a check ship does not run, naming the ones it does', () => {
    expect(checksToRun(all, [], ['d'])).toEqual({ refused: 'the soak runs no check d; its checks are a, b, c' });
  });
});

describe('a VM suite, the top layer, starting only once every layer below it passed on its commit', () => {
  const C = '4f1c2a9e0b7d3e5f6a8b9c0d1e2f3a4b5c6d7e8f';
  const step = (script: string) => ({ name: script, script, minutes: 1 });
  const lower = ['setup:binaries', 'test:unit', 'lint', 'test:integration:coupled', 'test:coupling'].map(step);
  const gates = (checked: ReturnType<typeof step>[]) => ({ record: { commit: C, checked }, onlyLedgerSinceParent: false });

  it('starts once every lower step passed on the commit it runs, and refuses nothing that is no VM suite', () => {
    expect(vmSuiteRefusal('test:instance-live', C, gates(lower), [])).toBeUndefined();
    expect(vmSuiteRefusal('test:browser-live', C, gates([]), [])).toBeUndefined();
  });

  it('refuses, naming each lower step not yet passed and how to run it, when the commit has not passed them all', () => {
    expect(vmSuiteRefusal('test:mesh-live', C, gates(lower.slice(0, 3)), [])).toBe(
      'mesh-live is a VM suite, the top layer, and runs only once every layer below it passed on 4f1c2a9e0b7d: every layer, gathering what each runs; the coupling rules, over the unit and integration tiers have not. On main at this commit, run npm run gate -- integration:coupled, then npm run gate -- coupling');
    expect(vmSuiteRefusal('test:release-live', C, { onlyLedgerSinceParent: false }, [])).toMatch(/^release-live is a VM suite, the top layer, and runs only once every layer below it passed on 4f1c2a9e0b7d: the pinned binaries, fetched and checked; typecheck and the unit tier; lint; /);
  });

  it('counts what the commit a ledger-only commit sits on passed', () => {
    expect(vmSuiteRefusal('test:routing-live', C, { parent: { commit: 'p', checked: lower }, onlyLedgerSinceParent: true }, [])).toBeUndefined();
  });

  it('refuses a checkout carrying what is not committed, since what it runs is not the commit that passed', () => {
    expect(vmSuiteRefusal('test:root-metrics-live', C, gates(lower), ['tests/lib/lab-root.ts'])).toBe(
      'root-metrics-live is a VM suite and runs on a commit, and this checkout carries what is not committed: tests/lib/lab-root.ts');
  });

  it('runs once every lower step has run on the commit, saying which failed, so one run gathers every failure; only a lower step never run refuses it', () => {
    const failed = [{ name: lower[3]!.script, script: lower[3]!.script, at: '2026-12-13T01:00:00.000Z', why: ['apps/backend/src/a.integration.test.ts > saves: expected 1 to be 2'] }];
    const ran = { record: { commit: C, checked: [...lower.slice(0, 3), lower[4]!], failed }, onlyLedgerSinceParent: false };
    expect(vmSuiteRefusal('test:mesh-live', C, ran, [])).toBeUndefined();
    expect(lowerFailures('test:mesh-live', C, ran)).toBe('mesh-live runs though test:integration:coupled failed on 4f1c2a9e0b7d, so every failure is gathered in one run; the commit cannot ship or release until it passes');
    expect(lowerFailures('test:mesh-live', C, gates(lower))).toBeUndefined();
    expect(vmSuiteRefusal('test:mesh-live', C, { record: { commit: C, checked: lower.slice(0, 3), failed }, onlyLedgerSinceParent: false }, [])).toMatch(/the coupling rules, over the unit and integration tiers have not/);
  });

  it('forgets a lower step\'s failure once it passed on the commit', () => {
    const failed = [{ name: 'lint', script: 'lint', at: '2026-12-13T01:00:00.000Z', why: [] }];
    expect(failedThrough({ record: { commit: C, checked: lower, failed }, onlyLedgerSinceParent: false })).toEqual([]);
    expect(failedThrough({ parent: { commit: 'p', failed }, onlyLedgerSinceParent: true })).toEqual(failed);
  });

  it('holds every VM suite of the release to it', () => {
    for (const suite of VM_SUITES) expect(vmSuiteRefusal(`test:${suite.script}`, C, gates([]), [])).toBeDefined();
  });
});

describe('one suite a person runs by hand, on the commit checked out, whatever the layers below it did there', () => {
  const C = '4f1c2a9e0b7d3e5f6a8b9c0d1e2f3a4b5c6d7e8f';
  const step = (script: string) => ({ name: script, script, minutes: 1 });
  const lower = ['setup:binaries', 'test:unit', 'lint', 'test:integration:coupled', 'test:coupling'].map(step);
  const gates = (checked: ReturnType<typeof step>[]) => ({ record: { commit: C, checked }, onlyLedgerSinceParent: false });
  const byHand = { byGate: false, binaries: ['kubectl', 'helm'] };
  const ALONE = 'release-live runs alone on 4f1c2a9e0b7d: every layer, gathering what each runs; the coupling rules, over the unit and integration tiers have not passed on it, so this run proves release-live alone. A pass is kept in tests/LAST-PASSED.md as run alone and counts toward no ship, soak or release, which run every layer on the commit they judge';

  it('starts a VM suite though lower layers never ran on the commit, saying which have not passed and that the run proves the suite alone', () => {
    expect(suiteStart('test:release-live', C, gates(lower.slice(0, 3)), [], byHand)).toEqual({ alone: ALONE });
    expect(suiteStart('test:mesh-live', C, { onlyLedgerSinceParent: false }, [], byHand)).toEqual({ alone: expect.stringMatching(/^mesh-live runs alone on 4f1c2a9e0b7d: the pinned binaries, fetched and checked; typecheck and the unit tier; lint; .* have not passed on it, so this run proves mesh-live alone\./) });
  });

  it('names a lower layer that failed on the commit among those not passed', () => {
    const failed = [{ name: 'lint', script: 'lint', at: '2026-12-13T01:00:00.000Z', why: [] }];
    expect(suiteStart('test:browser-live', C, { record: { commit: C, checked: [lower[0]!, lower[1]!, lower[3]!, lower[4]!], failed }, onlyLedgerSinceParent: false }, [], byHand)).toEqual({ alone: expect.stringMatching(/^browser-live runs alone on 4f1c2a9e0b7d: lint has not passed on it, so this run proves browser-live alone\./) });
  });

  it('says nothing of running alone once every lower layer passed on the commit', () => {
    expect(suiteStart('test:release-live', C, gates(lower), [], byHand)).toEqual({});
  });

  it('still refuses a VM suite a checkout carrying what is not committed', () => {
    expect(suiteStart('test:release-live', C, gates([]), ['tests/lib/lab-root.ts'], byHand)).toEqual({ refused: 'release-live is a VM suite and runs on a commit, and this checkout carries what is not committed: tests/lib/lab-root.ts' });
  });

  it('refuses a run alone when no pinned binary is fetched, saying how to fetch them', () => {
    expect(suiteStart('test:release-live', C, gates([]), [], { byGate: false, binaries: [] })).toEqual({ refused: 'release-live runs the pinned binaries, which have not been fetched into bin on this checkout: run npm run setup:binaries' });
  });

  it('holds a suite a gate starts to every lower layer having run on the commit, as before', () => {
    const byGate = { byGate: true, binaries: ['kubectl'] };
    expect(suiteStart('test:mesh-live', C, gates(lower.slice(0, 3)), [], byGate)).toEqual({ refused: vmSuiteRefusal('test:mesh-live', C, gates(lower.slice(0, 3)), []) });
    expect(vmSuiteRefusal('test:mesh-live', C, gates(lower.slice(0, 3)), [])).toMatch(/runs only once every layer below it passed/);
    const failed = [{ name: lower[3]!.script, script: lower[3]!.script, at: '2026-12-13T01:00:00.000Z', why: ['a > b: c'] }];
    const ran = { record: { commit: C, checked: [...lower.slice(0, 3), lower[4]!], failed }, onlyLedgerSinceParent: false };
    expect(suiteStart('test:mesh-live', C, ran, [], byGate)).toEqual({ said: lowerFailures('test:mesh-live', C, ran) });
    expect(suiteStart('test:mesh-live', C, gates(lower), [], byGate)).toEqual({});
  });

  it('knows a gate started it by what every gate hands the suites it starts', () => {
    expect(startedByGate({ KOALA_GATE_FAILURES: '/x/tests/test-failures.json' })).toBe(true);
    expect(startedByGate({})).toBe(false);
  });
});

describe('the commit each step\'s pass is measured from', () => {
  const step = (script: string, over: Partial<StepPassed> = {}): StepPassed => ({ name: script, script, minutes: 1, ...over });
  const steps = GATED_STEPS.filter((one) => ['test:integration:coupled', 'test:v1-live', 'test:browser-live'].includes(one.script));

  it('is, for each step on its own, the nearest ancestor on which that step passed, in full or by what reached it', () => {
    const ancestors = [
      { commit: 'c1' },
      { commit: 'c2', record: { commit: 'c2', checked: [step('test:integration:coupled', { at: '2026-12-13T01:00:00.000Z', scope: { ran: 'reaching', since: 'c4', files: 2, of: 9 } })] } },
      { commit: 'c3', record: { commit: 'c3', checked: [step('test:v1-live', { at: '2026-12-12T20:00:00.000Z' }), step('test:integration:coupled', { at: '2026-12-12T19:00:00.000Z' })] } },
    ];
    expect(stepBases(steps, ancestors)).toEqual({
      'test:integration:coupled': { base: { commit: 'c2', passedAt: '2026-12-13T01:00:00.000Z' } },
      'test:v1-live': { base: { commit: 'c3', passedAt: '2026-12-12T20:00:00.000Z' } },
      'test:browser-live': { none: 'no ancestor of this commit passed browser-live' },
    });
  });

  it('never carries a failure: a step whose nearest run failed runs in full, even when an older ancestor passed it', () => {
    const failedOn = 'f'.repeat(40);
    const ancestors = [
      { commit: failedOn, record: { commit: failedOn, failed: [{ name: 'v1', script: 'test:v1-live', at: '2026-12-13T01:00:00.000Z', why: [] }] } },
      { commit: 'c3', record: { commit: 'c3', checked: [step('test:v1-live', { at: '2026-12-12T20:00:00.000Z' })] } },
    ];
    expect(stepBases(steps, ancestors)['test:v1-live']).toEqual({ none: `v1-live failed on ${failedOn.slice(0, 12)}, its last run, and a failure is never carried` });
  });

  it('measures the gather from the run that failed, carrying the files that passed there and rerunning the ones that failed, when that run named every file that failed', () => {
    const failedOn = 'f'.repeat(40);
    const gather = (failed: { files?: string[] }) => [
      { commit: failedOn, record: { commit: failedOn, failed: [{ name: 'gather', script: 'test:integration:coupled', at: '2026-12-13T01:00:00.000Z', why: ['apps/backend/src/a.integration.test.ts: broke'], ...failed }] } },
      { commit: 'c3', record: { commit: 'c3', checked: [step('test:integration:coupled', { at: '2026-12-12T20:00:00.000Z' })] } },
    ];
    const files = ['apps/backend/src/a.integration.test.ts', 'packages/engine-core/src/b.test.ts'];
    expect(stepBases(steps, gather({ files }))['test:integration:coupled']).toEqual({ base: { commit: failedOn, passedAt: undefined, failedFiles: files } });
    expect(stepBases(steps, gather({}))['test:integration:coupled']).toEqual({ none: `integration:coupled failed on ${failedOn.slice(0, 12)} naming no test file that failed, and a failure is never carried` });
    expect(stepBases(steps, gather({ files: ['a run with no test to name'] }))['test:integration:coupled']).toEqual({ none: `integration:coupled failed on ${failedOn.slice(0, 12)} naming no test file that failed, and a failure is never carried` });
  });

  it('names the test files a failed step recorded failures for while it ran', () => {
    const before = { 'b.test.ts': [{ at: '1' }] };
    expect(failedFilesDuring(before, { 'b.test.ts': [{ at: '1' }, { at: '2' }], 'a.test.ts': [{ at: '2' }], 'c.test.ts': [] })).toEqual(['a.test.ts', 'b.test.ts']);
  });

  it('takes a step a ship recorded without its own time as passed when that ship was', () => {
    const ancestors = [{ commit: 'c1', record: { commit: 'c1', shipped: { at: '2026-12-12T22:00:00.000Z', steps: [step('test:browser-live')] } } }];
    expect(stepBases(steps, ancestors)['test:browser-live']).toEqual({ base: { commit: 'c1', passedAt: '2026-12-12T22:00:00.000Z' } });
    expect(stepBases(steps, [{ commit: 'c1', record: { commit: 'c1', checked: [step('test:browser-live')] } }])['test:browser-live']).toEqual({ base: { commit: 'c1', passedAt: undefined } });
  });
});

describe('what each step runs, from the commit its own pass is measured from', () => {
  const BASE = 'b'.repeat(40);
  const AT = '2026-12-12T20:00:00.000Z';
  const base = { commit: BASE, passedAt: AT };
  const measured = { imports: ['tests/v1-live.ts', 'tests/lib/v1-helper.ts'], proof: { ran: ['apps/backend/src/platform/store.ts', 'packages/engine-core/src/liveness.ts'] } };
  const unmeasured = { imports: ['tests/browser-live.ts'], proof: { none: 'it keeps no proof of what it runs' } };
  const suites: Record<string, SuitePlacing> = Object.fromEntries([...E2E_STEPS, ...RELEASE_STEPS].map((step) => [step.script, step.script === 'test:v1-live' ? measured : { ...unmeasured, imports: [`tests/${shortName(step.script)}.ts`] }]));
  const placing = (step: GateStep, changed: string[], tiers: StepPlacing['tiers']): StepPlacing => ({ base, changed, ...(tiers ? { tiers } : {}), ...(suites[step.script] ? { suite: suites[step.script] } : {}) });
  const scopes = (changed: string[], tiers: StepPlacing['tiers'] = { full: false, files: 3, of: 1848 }) => Object.fromEntries(GATED_STEPS.map((step) => [step.script, scopeOfStep(step, placing(step, changed, tiers))]));
  const nothing: StepScope = { ran: 'nothing', since: BASE, passedAt: AT };

  it('runs the cheap tier and the coupling rules in full whatever changed, as each takes the whole checkout', () => {
    const found = scopes(['tests/last-passed.json']);
    for (const script of ['setup:binaries', 'test:unit', 'lint', 'test:coupling']) expect(found[script]).toEqual({ ran: 'full', because: `${shortName(script)} takes the whole checkout every time` });
  });

  it('runs the release rehearsal in full on every commit, even one whose change touches nothing, since it updates root from the release before', () => {
    const found = scopes(['docs/notes.md'], { full: false, files: 0, of: 1848 });
    expect(found['test:release-live']).toEqual({ ran: 'full', because: 'release-live rehearses the update from the release before onto this commit, so a pass on an earlier commit says nothing of this one' });
    expect(found['test:routing-live']).toEqual(nothing);
  });

  it('runs a step in full when no ancestor passed it, saying so', () => {
    const v1 = GATED_STEPS.find((step) => step.script === 'test:v1-live')!;
    expect(scopeOfStep(v1, { none: 'no ancestor of this commit passed v1-live' })).toEqual({ ran: 'full', because: 'no ancestor of this commit passed v1-live' });
    expect(scopeOfStep(GATED_STEPS.find((step) => step.script === 'lint')!, { none: 'no ancestor of this commit passed lint' })).toEqual({ ran: 'full', because: 'lint takes the whole checkout every time' });
  });

  it('runs the gather over only the test files the coupler\'s plan reaches, out of every tier test file, and records nothing to run when it reaches none', () => {
    expect(scopes(['apps/backend/src/platform/store.ts'])['test:integration:coupled']).toEqual({ ran: 'reaching', since: BASE, files: 3, of: 1848 });
    expect(scopes(['docs/notes.md'], { full: false, files: 0, of: 1848 })['test:integration:coupled']).toEqual(nothing);
  });

  it('runs the whole gather when the coupler\'s plan cannot place the change, naming the file', () => {
    expect(scopes(['charts/koala/values.yaml'], { full: true, because: 'charts/koala/values.yaml, which every test may read' })['test:integration:coupled']).toEqual({ ran: 'full', because: 'charts/koala/values.yaml, which every test may read' });
    const gather = GATED_STEPS.find((step) => step.script === 'test:integration:coupled')!;
    expect(scopeOfStep(gather, placing(gather, ['apps/backend/src/platform/store.ts'], undefined))).toEqual({ ran: 'full', because: 'the coupler made no plan of the tier test files the change reaches' });
  });

  it('places nothing for the ledgers and notes', () => {
    const found = scopes(['tests/last-passed.json', 'tests/audits/restore-live.ts.md', 'CLAUDE.md']);
    for (const step of [...E2E_STEPS, ...RELEASE_STEPS].filter((one) => one.script !== 'test:release-live')) expect(found[step.script]).toEqual(nothing);
    expect(found['test:release-live']).toMatchObject({ ran: 'full' });
  });

  it('places the repository\'s own configuration only on the steps that read it', () => {
    const suitesOnly = [...E2E_STEPS, ...RELEASE_STEPS].filter((one) => one.script !== 'test:release-live');
    for (const path of ['.gitleaksignore', '.gitignore', 'apps/frontend/.gitignore', '.graphifyignore', '.vscode/settings.json', '.notes.txt', '.agents/AGENTS.md', '.hermes/plans/a.md', '.opencode/plans/a.txt', '.claude/settings.json', '.githooks/pre-push', '.github/workflows/release.yml', 'apps/backend/eslint.config.js', 'packages/cdktf-infra/eslint.config.mjs']) {
      const found = scopes([path], { full: false, files: 0, of: 1848 });
      for (const step of suitesOnly) expect(found[step.script], `${path} for ${step.script}`).toEqual(nothing);
    }
    expect(readersOf('.gitleaksignore')).toEqual([]);
    expect(readersOf('apps/backend/eslint.config.js')).toEqual(['lint']);
    expect(readersOf('.githooks/reference-transaction')).toEqual(['test:integration:coupled']);
    expect(readersOf('.claude/hooks/tdd-gate.sh')).toEqual(['test:unit', 'test:integration:coupled']);
    expect(readersOf('.github/workflows/release.yml')).toEqual(['test:unit', 'test:integration:coupled']);
    expect(readersOf('.dockerignore')).toBeUndefined();
    expect(readersOf('apps/backend/src/platform/store.ts')).toBeUndefined();
    expect(scopes(['.dockerignore'])['test:mesh-live']).toEqual({ ran: 'full', because: '.dockerignore changed, and it keeps no proof of what it runs' });
  });

  it('hands the coupler\'s plan for the gather only the changed paths the gather reads', () => {
    expect(readByGather(['.gitleaksignore', 'apps/backend/eslint.config.js', '.githooks/pre-push', 'apps/backend/src/platform/store.ts', '.vscode/settings.json'])).toEqual(['.githooks/pre-push', 'apps/backend/src/platform/store.ts']);
  });

  it('follows a changed shell script to every file that runs it, through the scripts that run it, leaving out files that only name it: notes, the register, the ledgers, the pins, compose files, and messages', () => {
    const named: Record<string, string[]> = {
      'root-ready.sh': [
        'scripts/root-node/root-ready.sh', 'scripts/root-node/update.sh', 'scripts/root-node/packages.sh', 'scripts/root-node/tests/root-ready.bats', 'docs/runbook.md',
        'tests/alignment/decisions.ts', 'tests/alignment/answers.ts', 'tests/alignment/v1-flows.ts', 'tests/test-failures.json', 'tests/last-passed.json', 'tests/LAST-PASSED.md',
        'dependencies.pins.json', 'docker-compose.mongo.yml', 'tests/lib/lab-root.ts', 'tests/lib/release-lab.ts', 'apps/backend/src/root/ready.integration.test.ts', 'charts/koala/values.yaml',
      ],
      'update.sh': ['scripts/root-node/update.sh', 'scripts/root-node/release-watch.sh', 'apps/backend/src/root/update.ts', 'scripts/root-node/root-ready.sh'],
    };
    const texts: Record<string, string> = {
      'scripts/root-node/root-ready.sh': 'die "update.sh waits on this"\n',
      'scripts/root-node/update.sh': 'ROOT_READY_SH="${HERE}/root-ready.sh"\nsource "$ROOT_READY_SH"\n',
      'scripts/root-node/packages.sh': 'die "run dnf upgrade, then bootstrap.sh and root-ready.sh again"\n',
      'scripts/root-node/release-watch.sh': 'bash "$copy/update.sh" "$wanted"\n',
      'scripts/root-node/tests/root-ready.bats': 'setup() {\n  under_test "$BATS_TEST_DIRNAME/../root-ready.sh"\n}\n',
      'tests/lib/lab-root.ts': 'spawn(\'ssh\', [`sudo bash ${R}/scripts/root-node/root-ready.sh wait`]);\n',
      'tests/lib/release-lab.ts': "throw new Error('root-ready.sh said root is not ready');\n",
      'apps/backend/src/root/ready.integration.test.ts': "it('waits as root-ready.sh does', () => {});\n",
      'apps/backend/src/root/update.ts': "spawnSync('bash', [join(ROOT, 'scripts/root-node/update.sh')]);\n",
      'charts/koala/values.yaml': 'command: [bash, /scripts/root-ready.sh]\n',
    };
    const read = (file: string): string => { const text = texts[file]; if (text === undefined) throw new Error(`${file} was read`); return text; };
    expect(scriptReaders('scripts/root-node/root-ready.sh', (literal) => named[literal] ?? [], read)).toEqual({
      scripts: ['scripts/root-node/release-watch.sh', 'scripts/root-node/root-ready.sh', 'scripts/root-node/update.sh'],
      readers: ['apps/backend/src/root/ready.integration.test.ts', 'apps/backend/src/root/update.ts', 'charts/koala/values.yaml', 'scripts/root-node/tests/root-ready.bats', 'tests/lib/lab-root.ts'],
    });
  });

  it('runs a suite for a changed shell script only when a file it imports, or code its proof ran, or a file no proof can place runs the script', () => {
    const SCRIPT = 'scripts/root-node/root-ready.sh';
    const withReaders = (readers: string[]) => (step: GateStep) => scopeOfStep(step, { ...placing(step, [SCRIPT], undefined), shellReaders: { [SCRIPT]: readers } });
    const v1 = GATED_STEPS.find((step) => step.script === 'test:v1-live')!;
    const browser = GATED_STEPS.find((step) => step.script === 'test:browser-live')!;
    expect(withReaders(['scripts/root-node/tests/root-ready.bats', 'tests/lib/lab-root.ts', 'apps/backend/src/a.integration.test.ts'])(v1)).toEqual(nothing);
    expect(withReaders(['scripts/root-node/tests/root-ready.bats', 'tests/lib/lab-root.ts'])(browser)).toEqual(nothing);
    expect(withReaders(['tests/lib/v1-helper.ts'])(v1)).toEqual({ ran: 'full', because: `${SCRIPT}, which tests/lib/v1-helper.ts runs, changed` });
    expect(withReaders(['apps/backend/src/platform/store.ts'])(v1)).toEqual({ ran: 'full', because: `${SCRIPT}, which apps/backend/src/platform/store.ts runs, changed` });
    expect(withReaders(['apps/backend/src/files/upload.ts'])(v1)).toEqual(nothing);
    expect(withReaders(['apps/backend/src/files/upload.ts'])(browser)).toEqual({ ran: 'full', because: `${SCRIPT}, which apps/backend/src/files/upload.ts runs, changed, and it keeps no proof of what it runs` });
    expect(withReaders(['charts/koala/templates/job.yaml'])(v1)).toEqual({ ran: 'full', because: `${SCRIPT}, which charts/koala/templates/job.yaml runs, changed, a file no proof places` });
    expect(withReaders([])(v1)).toEqual({ ran: 'full', because: `${SCRIPT}, which no file runs, changed` });
  });

  it('runs a suite in full when a file it ran on the full ship changed, naming the file', () => {
    expect(scopes(['packages/engine-core/src/liveness.ts'])['test:v1-live']).toEqual({ ran: 'full', because: `packages/engine-core/src/liveness.ts, which it ran on ${BASE.slice(0, 12)}, changed` });
  });

  it('leaves a suite unchanged since the full ship when the code that changed is in a process its proof measured but it never ran', () => {
    expect(scopes(['apps/backend/src/files/upload.ts', 'packages/engine-core/src/clock.ts', 'apps/backend/src/files/upload.test.ts'])['test:v1-live']).toEqual(nothing);
  });

  it('runs a suite in full for what its proof cannot place: code of a process it never measured, a chart, a script, the pins, a manifest', () => {
    for (const path of ['apps/frontend/src/App.tsx', 'apps/local-agent/src/agent.ts', 'charts/koala/templates/backend.yaml', 'scripts/dev.sh', 'dependencies.pins.json', 'k8s/root-backend/account.yaml', 'package-lock.json']) {
      expect(scopes([path])['test:v1-live']).toEqual({ ran: 'full', because: `${path} is not code its kept proof measured` });
    }
  });

  it('runs a suite with no proof in full for any change outside the tests, saying it keeps none', () => {
    expect(scopes(['apps/backend/src/files/upload.ts'])['test:browser-live']).toEqual({ ran: 'full', because: 'apps/backend/src/files/upload.ts changed, and it keeps no proof of what it runs' });
    expect(scopes(['apps/backend/src/files/upload.ts'])['test:mesh-live']).toEqual({ ran: 'full', because: 'apps/backend/src/files/upload.ts changed, and it keeps no proof of what it runs' });
  });

  it('runs, for a changed runner, only the canary of each gate list, browser-live for ship and hardening-live for the release', () => {
    for (const runner of ['tests/lib/run-live.ts', 'tests/lib/run-live-signals.ts', 'tests/lib/vm-rounds.ts', 'tests/lib/gates.ts', 'tests/lib/gate-runs.ts', 'tests/ship.ts', 'tests/release.ts']) {
      const found = scopes([runner]);
      expect(found['test:browser-live']).toEqual({ ran: 'full', because: `${runner} changed; runs as the runner's canary` });
      expect(found['test:hardening-live']).toEqual({ ran: 'full', because: `${runner} changed; runs as the runner's canary` });
      for (const other of ['test:v1-live', 'test:checks-live', 'test:odoo-release-live', 'test:mesh-live', 'test:routing-live', 'test:root-metrics-live', 'test:instance-live', 'test:restore-live']) expect(found[other], `${other} for ${runner}`).toEqual(nothing);
    }
  });

  it('runs a suite whose own file or an import of it changed, and no other suite for test code', () => {
    expect(scopes(['tests/lib/v1-helper.ts'])['test:v1-live']).toEqual({ ran: 'full', because: 'tests/lib/v1-helper.ts, which it runs, changed' });
    expect(scopes(['tests/lib/v1-helper.ts'])['test:browser-live']).toEqual(nothing);
    expect(scopes(['tests/restore-live.ts'])['test:restore-live']).toEqual({ ran: 'full', because: 'tests/restore-live.ts, which it runs, changed' });
    expect(scopes(['apps/backend/src/platform/store.integration.test.ts'])['test:browser-live']).toEqual(nothing);
    expect(scopes(['scripts/root-node/tests/k3s.bats'])['test:browser-live']).toEqual(nothing);
  });

  it('runs the gather over the files reaching the change through the coupler\'s own rerun, and every other step by its own script', () => {
    const gather = GATED_STEPS.find((step) => step.script === 'test:integration:coupled')!;
    expect(argsOfStep(gather, { ran: 'reaching', since: BASE, files: 3, of: 1848 })).toEqual(['run', 'coverage:gaps', '--silent', '--', '--since', BASE]);
    expect(argsOfStep(gather, { ran: 'full', because: 'x' })).toBeUndefined();
    expect(argsOfStep(gather, undefined)).toBeUndefined();
  });

  it('records each step nothing reaches as passed now, unless it passed on this commit already', () => {
    const found = scopes(['apps/backend/src/files/upload.ts']);
    const checked = [{ name: 'browser', script: 'test:browser-live', minutes: 3 }];
    expect(passedUnchanged(GATED_STEPS, found, checked, '2026-12-13T01:00:00.000Z').map((step) => [step.script, step.minutes, step.at, step.scope])).toEqual([
      ['test:v1-live', 0, '2026-12-13T01:00:00.000Z', nothing],
    ]);
  });

  it('reruns the files that failed where the gather last ran, beside what the change since reaches, and hands them to the run', () => {
    const gather = GATED_STEPS.find((step) => step.script === 'test:integration:coupled')!;
    const failedFiles = ['apps/backend/src/a.integration.test.ts'];
    const scope = scopeOfStep(gather, { base: { commit: BASE, passedAt: undefined, failedFiles }, changed: ['apps/backend/src/a.ts'], tiers: { full: false, files: 4, of: 1848 } });
    expect(scope).toEqual({ ran: 'reaching', since: BASE, files: 4, of: 1848, failed: failedFiles });
    expect(argsOfStep(gather, scope)).toEqual(['run', 'coverage:gaps', '--silent', '--', '--since', BASE, '--also', failedFiles.join(',')]);
    expect(scopeSaid(scope)).toBe(`ran 4 of 1848 files: the 1 that failed on ${BASE.slice(0, 12)} and those the change since reaches`);
    expect(scopeOfStep(gather, { base: { commit: BASE, passedAt: undefined, failedFiles }, changed: [], tiers: { full: true, because: 'charts/koala/values.yaml' } })).toEqual({ ran: 'full', because: 'charts/koala/values.yaml' });
  });

  it('says each decision in one line', () => {
    expect(scopeSaid({ ran: 'full', because: 'lint takes the whole checkout every time' })).toBe('ran in full: lint takes the whole checkout every time');
    expect(scopeSaid({ ran: 'reaching', since: BASE, files: 3, of: 1848 })).toBe(`ran 3 of 1848 files reaching the change since ${BASE.slice(0, 12)}`);
    expect(scopeSaid(nothing)).toBe(`nothing it covers changed since ${BASE.slice(0, 12)}, passed there at ${AT}`);
    expect(scopeSaid({ ran: 'nothing', since: BASE })).toBe(`nothing it covers changed since ${BASE.slice(0, 12)}, where it passed`);
  });
});

describe('a commit shipped by what reached each step', () => {
  const incremental = { at: '2026-12-13T01:00:00.000Z', steps: [{ name: 'v1', script: 'test:v1-live', minutes: 0, scope: { ran: 'nothing', since: 'b', passedAt: 'x' } as StepScope }] };

  it('lets main take it on its own ship record, as a ship that ran every step', () => {
    expect(pushRefusal('refs/heads/main', { record: { commit: 'c', shipped: incremental }, onlyLedgerSinceParent: false })).toBeUndefined();
    expect(pushRefusal('refs/heads/main', { record: { commit: 'c', checked: incremental.steps }, onlyLedgerSinceParent: false })).toMatch(/npm run ship/);
  });

  it('starts a VM suite on the lower steps ship recorded for it, whichever way each was decided', () => {
    const lower = [
      { name: 'b', script: 'setup:binaries', minutes: 1, scope: { ran: 'full', because: 'x' } as StepScope },
      { name: 'u', script: 'test:unit', minutes: 1 },
      { name: 'l', script: 'lint', minutes: 1 },
      { name: 'i', script: 'test:integration:coupled', minutes: 1, scope: { ran: 'reaching', since: 'b', files: 2, of: 9 } as StepScope },
      { name: 'c', script: 'test:coupling', minutes: 0, scope: { ran: 'nothing', since: 'b', passedAt: 'x' } as StepScope },
    ];
    expect(vmSuiteRefusal('test:mesh-live', 'c', { record: { commit: 'c', checked: lower }, onlyLedgerSinceParent: false }, [])).toBeUndefined();
    expect(vmSuiteRefusal('test:mesh-live', 'c', { record: { commit: 'c', checked: lower.slice(1) }, onlyLedgerSinceParent: false }, [])).toMatch(/setup:binaries/);
  });
});


describe('marking an earlier commit on main shipped from its own record', () => {
  const passed = (script: string) => ({ name: script, script, minutes: 1, at: '2026-12-14T05:00:00.000Z' });
  it('marks it shipped only when every step of the merge lane passed on that commit, naming each that did not', () => {
    const all = SHIP_STEPS.map((step) => passed(step.script));
    expect(shippedByRecord(all, [], '2026-12-14T15:00:00.000Z')).toEqual({ shipped: { at: '2026-12-14T15:00:00.000Z', steps: all } });
    const missing = SHIP_STEPS[1]!;
    const without = all.filter((step) => step.script !== missing.script);
    expect(shippedByRecord(without, [], '2026-12-14T15:00:00.000Z')).toEqual({ refused: `it has not passed ${shortName(missing.script)} on this commit; ship it from main's head, which runs what it lacks` });
    expect(shippedByRecord(all, [{ name: missing.name, script: missing.script, at: '2026-12-14T06:00:00.000Z', why: ['red'] }], '2026-12-14T15:00:00.000Z')).toEqual({ refused: `it has not passed ${shortName(missing.script)} on this commit; ship it from main's head, which runs what it lacks` });
  });
});

describe('a file that changes in the checkout while a gate runs', () => {
  const every = [...SHIP_STEPS, ...LOWER_STEPS, ...SOAK_STEPS];
  const unit = { name: 'unit', script: 'test:unit' };
  const live = { name: 'the v1 flows, live', script: 'test:v1-live' };

  it('voids only the steps that read it: an agent\'s own settings void the unit tier and the gather, and no live or VM suite', () => {
    const changed = ['.claude/settings.json'];
    expect(voidedBy('test:unit', changed)).toEqual(changed);
    expect(voidedBy('test:integration:coupled', changed)).toEqual(changed);
    expect(SOAK_STEPS.filter((step) => voidedBy(step.script, changed).length > 0)).toEqual([]);
    expect(voidedBy('lint', changed)).toEqual([]);
    expect(voidedBy('lint', ['eslint.config.mjs'])).toEqual(['eslint.config.mjs']);
    expect(voidedBy('test:unit', ['eslint.config.mjs'])).toEqual([]);
  });

  it('voids every step when it is source, which every step reads', () => {
    const changed = ['apps/backend/src/platform/accounts/accounts.ts'];
    expect(every.filter((step) => voidedBy(step.script, changed).length === 0)).toEqual([]);
  });

  it('voids every step when nothing says who reads it', () => {
    for (const path of ['something/new.toml', 'tests/', 'Dockerfile', '.claudeignore']) {
      expect(every.filter((step) => voidedBy(step.script, [path]).length === 0), path).toEqual([]);
    }
  });

  it('voids nothing when nothing reads it', () => {
    expect(every.filter((step) => voidedBy(step.script, ['.notes.txt', '.vscode/settings.json']).length > 0)).toEqual([]);
  });

  it('is said as that step\'s failure, naming the file and only the files it reads', () => {
    const changed = ['.vscode/settings.json', '.claude/settings.json', 'apps/backend/src/index.ts'];
    expect(voidSaid(unit, changed, 'while')).toBe('.claude/settings.json, apps/backend/src/index.ts changed in the checkout while unit ran, and unit reads them, so what it tested is not this commit; it runs again once the checkout is back');
    expect(voidSaid(unit, ['.claude/settings.json'], 'before')).toBe('not run: .claude/settings.json is not as this commit has it, and unit reads it, so a run would not test this commit; it runs once the checkout is back');
    expect(voidSaid(live, ['.claude/settings.json'], 'while')).toBeUndefined();
    expect(voidSaid(live, [], 'before')).toBeUndefined();
    expect(voidSaid(live, Array.from({ length: 10 }, (_, at) => `src/${at}.ts`), 'while')).toContain('src/7.ts, … changed in the checkout');
  });

  it('turns a suite of a round that read it into a failure, and leaves the others of the round as they ended', () => {
    const results = [
      { step: live, passed: true, minutes: 3 },
      { step: unit, passed: true, minutes: 1 },
      { step: { name: 'release, live', script: 'test:release-live' }, passed: false, minutes: 0, notRun: 'world A could not be built' },
    ];
    const judged = voidedResults(results, ['.claude/settings.json']);
    expect(judged[0]).toEqual(results[0]);
    expect(judged[1]).toEqual({ ...results[1], passed: false, voided: voidSaid(unit, ['.claude/settings.json'], 'while') });
    expect(judged[2]).toEqual(results[2]);
    expect(voidedResults(results, ['apps/backend/src/index.ts']).map((one) => one.passed)).toEqual([false, false, false]);
    expect(voidedResults(results, [])).toEqual(results);
  });
});

describe('what a gate commits of its ledger', () => {
  it('is, for the soak, only the log of runs, and for ship everything its steps keep but the untested list, which only a person\'s prune changes', () => {
    expect(RUN_LOG_FILES).toEqual(['tests/last-passed.json', 'tests/LAST-PASSED.md', 'tests/test-failures.json']);
    expect(SHIP_LEDGER_FILES).toEqual(LEDGER_FILES.filter((path) => path !== 'tests/coupling/untested.json'));
    expect(RUN_LOG_FILES.every((path) => SHIP_LEDGER_FILES.includes(path))).toBe(true);
    expect(LEDGER_FILES).toContain('tests/coupling/untested.json');
  });

  it('says in one style what the commit passed or failed, for ship as it always has and for the soak by name', () => {
    expect(ledgerMessage('0123456789abcdef', 'ship', [])).toBe('The live ledger records 0123456789ab passing ship');
    expect(ledgerMessage('0123456789abcdef', 'ship', [], ['test:unit', 'test:coupling'])).toBe('The live ledger records 0123456789ab passing unit, coupling');
    expect(ledgerMessage('0123456789abcdef', 'ship', ['test:unit', 'lint'])).toBe('The live ledger records 0123456789ab failing unit, lint');
    expect(ledgerMessage('0123456789abcdef', 'ship', undefined)).toBe('The live ledger records 0123456789ab failing before its steps ran');
    expect(ledgerMessage('0123456789abcdef', 'soak', [])).toBe('The live ledger records 0123456789ab passing soak');
    expect(ledgerMessage('0123456789abcdef', 'soak', ['test:v1-live', 'test:release-live'])).toBe('The live ledger records 0123456789ab failing v1-live, release-live in the soak');
    expect(ledgerMessage('0123456789abcdef', 'soak', undefined)).toBe('The live ledger records 0123456789ab not yet soaked, with no suite failing');
  });
});

describe('a hotfix of an earlier commit on main', () => {
  it('takes its typecheck from that commit\'s own record, as the unit step starts with it, and refuses when neither passed there', () => {
    const unit = { name: 'unit', script: 'test:unit', minutes: 4, at: '2026-12-14T05:56:43.026Z' };
    expect(hotfixFromRecord([unit])).toEqual({ steps: [{ name: 'typecheck', script: 'typecheck', minutes: 0, at: '2026-12-14T05:56:43.026Z' }] });
    const typecheck = { name: 'typecheck', script: 'typecheck', minutes: 1, at: '2026-12-14T06:00:00.000Z' };
    expect(hotfixFromRecord([typecheck])).toEqual({ steps: [typecheck] });
    expect(hotfixFromRecord([])).toEqual({ refused: 'it has not passed the typecheck on that commit, and a step is never run against another commit\'s files' });
  });
});
