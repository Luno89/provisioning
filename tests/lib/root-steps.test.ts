import { describe, expect, it } from 'vitest';
import { mappedTrace, repositoriesOf, revisionOf, stepVm } from './root-steps.js';
import { rootBaseKey } from './vm-cache.js';

describe('a shell trace taken inside a step VM', () => {
  it('names this repo\'s files where it named the VM\'s copy of them, and keeps every other line', () => {
    const trace = [
      '+@@/opt/koala-steps@@/opt/koala-steps/scripts/root-node/k3s.sh@@4@@ install -d /x',
      '++@@/opt/koala-steps@@scripts/cluster.sh@@88@@ curl -fsSL',
      'plain output',
    ].join('\n');
    expect(mappedTrace(trace, '/opt/koala-steps', '/home/me/repo')).toBe([
      '+@@/home/me/repo@@/home/me/repo/scripts/root-node/k3s.sh@@4@@ install -d /x',
      '++@@/home/me/repo@@scripts/cluster.sh@@88@@ curl -fsSL',
      'plain output',
    ].join('\n'));
  });
});

describe('the base image the root step VMs start from', () => {
  const ours = [Buffer.from('packages.sh'), Buffer.from('pins')];

  it('is built again when AlmaLinux publishes to a repository root installs from, so a step test meets the packages a new server would', () => {
    const today = rootBaseKey(ours, ['1796142748', '1796142738']);
    expect(rootBaseKey(ours, ['1796142748', '1796142738'])).toBe(today);
    expect(rootBaseKey(ours, ['1796229148', '1796142738'])).not.toBe(today);
    expect(rootBaseKey([Buffer.from('packages.sh changed'), Buffer.from('pins')], ['1796142748', '1796142738'])).not.toBe(today);
  });

  it('reads each repository\'s revision from its metadata, and refuses metadata that names none', () => {
    expect(revisionOf('<repomd xmlns="http://linux.duke.edu/metadata/repo">\n  <revision>1796142748</revision>\n  <data type="primary"/>\n</repomd>', 'BaseOS')).toBe('1796142748');
    expect(() => revisionOf('<repomd></repomd>', 'BaseOS')).toThrow('BaseOS\'s repository metadata names no revision, so whether the base image is current cannot be told');
  });

  it('asks the repositories of the AlmaLinux release the pinned image comes from', () => {
    expect(repositoriesOf('https://repo.almalinux.org/almalinux/10/cloud/x86_64/images/AlmaLinux-10-GenericCloud-10.3-20261116.0.x86_64.qcow2')).toEqual([
      { name: 'BaseOS', url: 'https://repo.almalinux.org/almalinux/10/BaseOS/x86_64/os/repodata/repomd.xml' },
      { name: 'AppStream', url: 'https://repo.almalinux.org/almalinux/10/AppStream/x86_64/os/repodata/repomd.xml' },
    ]);
  });
});

describe('a step VM', () => {
  it('is made only on the base image its layer built once before its tests, and never builds one in a hook', async () => {
    await expect(stepVm('step-without-a-base')).rejects.toThrow('no base image of root was built for this layer: the container layer builds it once before its tests (tests/root-steps/root-base-setup.ts), and a hook never builds one');
  });
});
