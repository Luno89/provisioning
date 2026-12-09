import { describe, expect, it } from 'vitest';
import { RUN_PARENT_VARIABLE, RUN_VARIABLE, runStamp } from '@koala/environments';
import { FILE_MARK, fittedName, testNamespaces } from './test-namespaces.js';
import { PRIVATE_CLUSTERS } from './private-cluster.js';

const shared = { admin: '', place: { image: 'rancher/k3s', name: 'koala-k3s-test', folder: '/nowhere', port: '6443' } };

describe('naming a test\'s namespaces on the shared k3s', () => {
  it('gives a new name each time it is asked, the same prefix included, so two cases of a file never make one namespace twice', () => {
    const namespaces = testNamespaces(shared);
    const names = [namespaces.name('setup-cpu'), namespaces.name('setup-cpu'), namespaces.name('setup-cpu-none')];
    expect(new Set(names).size).toBe(3);
    for (const name of names) expect(name.startsWith(FILE_MARK)).toBe(true);
  });

  it('keeps every name of one set apart from another set\'s, so each set removes only its own', () => {
    const one = testNamespaces(shared);
    const other = testNamespaces(shared);
    const mine = [one.name('shop'), one.name('shop')];
    const theirs = [other.name('shop'), other.name('shop')];
    expect(mine.some((name) => theirs.includes(name))).toBe(false);
  });

  const childMark = `${runStamp({ [RUN_VARIABLE]: '4242:1234:/repo/one', [RUN_PARENT_VARIABLE]: '4241:1200:/repo/one' })}-a1b2c3d4e5z`;
  const kubernetesName = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

  it('fits every private cluster\'s namespace under a child run\'s stamp into Kubernetes\' 63 characters, the stamp kept first so a sweep finds it', () => {
    const longest = Object.values(PRIVATE_CLUSTERS).flat().reduce((one, other) => (other.length > one.length ? other : one));
    const names = Object.values(PRIVATE_CLUSTERS).flat().map((name) => fittedName(childMark, `vc-${name}`));
    expect(fittedName(childMark, `vc-${longest}`)).toMatch(kubernetesName);
    for (const name of names) {
      expect(name).toMatch(kubernetesName);
      expect(name.startsWith(childMark)).toBe(true);
    }
    expect(new Set(names).size).toBe(names.length);
  });

  it('keeps two long names that differ only past the room apart, and leaves a name that fits as it reads', () => {
    const one = fittedName(childMark, `vc-${'a'.repeat(60)}-one`);
    const other = fittedName(childMark, `vc-${'a'.repeat(60)}-two`);
    expect(one).toMatch(kubernetesName);
    expect(other).toMatch(kubernetesName);
    expect(one).not.toBe(other);
    expect(fittedName(childMark, 'stamped')).toBe(`${childMark}-stamped`);
  });
});
