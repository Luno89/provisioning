import { describe, expect, it } from 'vitest';
import { FILE_MARK, testNamespaces } from './test-namespaces.js';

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
});
