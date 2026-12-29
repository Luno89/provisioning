import { describe, expect, it } from 'vitest';
import { k3sConfig, K3S_NODE_PORTS, k3sMemoryReserved, MACHINE_K3S_RESET_SCRIPT, MACHINE_UNINSTALL_SCRIPT, sudoRule, withMirror } from './k3s-files.js';

describe('k3s\'s settings on a machine', () => {
  it('answers on the machine\'s private address with its certificate, writes a kubeconfig the person\'s group reads, and runs no load balancer of its own', () => {
    expect(k3sConfig('100.64.0.7', 'luno')).toBe('disable:\n  - traefik\n  - servicelb\ntls-san:\n  - 100.64.0.7\nwrite-kubeconfig-mode: "0640"\nwrite-kubeconfig-group: luno\n');
    expect(K3S_NODE_PORTS).toBe('kube-proxy-arg+:\n  - nodeport-addresses=127.0.0.1/32,100.64.0.0/10\n');
  });

  it('holds back 15% of the machine\'s memory for the person, at least 2 GB, so pods are never placed in memory they use', () => {
    const GiB = 1024 * 1024;
    expect(k3sMemoryReserved(12 * GiB)).toBe('kubelet-arg+:\n  - system-reserved=memory=2048Mi\n');
    expect(k3sMemoryReserved(64 * GiB)).toBe('kubelet-arg+:\n  - system-reserved=memory=9830Mi\n');
    expect(k3sMemoryReserved(2 * GiB)).toBe('kubelet-arg+:\n  - system-reserved=memory=1024Mi\n');
  });

  it('adds a pull-through cache as a registry\'s mirror, its endpoint the cache rather than the registry', () => {
    expect(withMirror(undefined, 'docker.io', 'http://127.0.0.1:5101')).toBe('mirrors:\n  "docker.io":\n    endpoint:\n      - "http://127.0.0.1:5101"\n');
    const both = withMirror(withMirror(undefined, 'registry.koala.test:5000'), 'docker.io', 'http://127.0.0.1:5101');
    expect(both).toBe('mirrors:\n  "docker.io":\n    endpoint:\n      - "http://127.0.0.1:5101"\n  "registry.koala.test:5000":\n    endpoint:\n      - "http://registry.koala.test:5000"\n');
  });

  it('adds root\'s registry as a mirror, keeping every mirror already there', () => {
    expect(withMirror(undefined, 'registry.koala.test:5000')).toBe('mirrors:\n  "registry.koala.test:5000":\n    endpoint:\n      - "http://registry.koala.test:5000"\n');
    expect(withMirror('mirrors:\n  "docker.io":\n    endpoint:\n      - "https://mirror.example"\nconfigs: {}\n', 'registry.koala.test:5000')).toBe(
      'mirrors:\n  "registry.koala.test:5000":\n    endpoint:\n      - "http://registry.koala.test:5000"\n  "docker.io":\n    endpoint:\n      - "https://mirror.example"\nconfigs: {}\n',
    );
    expect(withMirror('configs: {}\n', 'r.test')).toBe('configs: {}\nmirrors:\n  "r.test":\n    endpoint:\n      - "http://r.test"\n');
  });

  it('leaves the registries alone once the mirror is there, and when root names no registry', () => {
    const there = 'mirrors:\n  "r.test":\n    endpoint:\n      - "http://elsewhere"\n';
    expect(withMirror(there, 'r.test')).toBe(there);
    expect(withMirror(undefined, '')).toBeUndefined();
    expect(withMirror('configs: {}\n', '')).toBe('configs: {}\n');
  });

  it('lets only the person start and stop k3s, start its cluster over, remove what the join installed, and follow k3s\'s own journal, without a password', () => {
    expect(sudoRule('luno', { systemctl: '/usr/bin/systemctl', journalctl: '/usr/bin/journalctl' })).toBe('luno ALL=(root) NOPASSWD: /usr/bin/systemctl start k3s, /usr/bin/systemctl stop k3s, /usr/local/bin/k3s-killall.sh, /usr/local/lib/koala/machine-uninstall.sh, /usr/local/lib/koala/machine-k3s-reset.sh, /usr/bin/journalctl --unit k3s --follow --lines 1 --output json --no-pager\n');
  });

  it('starts the cluster over by stopping k3s and removing all it kept, leaving k3s installed with its settings', () => {
    expect(MACHINE_K3S_RESET_SCRIPT).toBe('#!/bin/sh\nset -e\nsystemctl stop k3s\n/usr/local/bin/k3s-killall.sh\nrm -rf /var/lib/rancher/k3s /var/lib/kubelet /run/k3s /run/flannel /etc/rancher/k3s/k3s.yaml /etc/rancher/node\n');
  });

  it('removes bubblewrap only when the join installed it, and leaves it when something else the person has needs it', () => {
    expect(MACHINE_UNINSTALL_SCRIPT).toContain('\nif [ -f /etc/koala/bubblewrap ]; then\n  rpm -e bubblewrap 2>/dev/null || dpkg -r bubblewrap 2>/dev/null || echo "bubblewrap stays: something else here needs it"\n  rm -f /etc/koala/bubblewrap\nfi\n');
  });

  it('removes the way to start the cluster over with the rest of what the join installed', () => {
    expect(MACHINE_UNINSTALL_SCRIPT).toContain('/usr/local/lib/koala/machine-k3s-reset.sh');
  });
});
