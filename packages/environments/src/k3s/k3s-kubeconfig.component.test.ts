import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Command } from '@koala/provision';
import { fakeCommands } from '@koala/provision/testing';
import { k3sKubeconfig, K3S_IMAGE } from './k3s.js';

const WRITTEN = 'apiVersion: v1\nclusters:\n- cluster:\n    certificate-authority-data: Y2E=\n    server: https://127.0.0.1:6443\n  name: default\nusers:\n- name: default\n  user:\n    client-certificate-data: Y2VydA==\n    client-key-data: a2V5\n';

const k3sWriting = (said: string[]) => fakeCommands((command: Command) => {
  const args = command.args ?? [];
  if (command.command === 'docker' && args[0] === 'cp') {
    writeFileSync(args[2]!, said.length > 1 ? said.shift()! : said[0]!);
    return {};
  }
  return undefined;
});

describe('the kubeconfig k3s in its container writes, taken out for this computer', () => {
  it('is not kept while k3s has not finished writing it, and is taken once it has, pointed at the place\'s port', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'koala-k3s-kubeconfig-'));
    const place = { image: K3S_IMAGE, name: 'koala-k3s-0000aaaa', folder, port: '40123' };
    const commands = k3sWriting(['', WRITTEN]);
    await expect(k3sKubeconfig(place, commands)).rejects.toThrow('k3s has not finished writing its kubeconfig in koala-k3s-0000aaaa yet');
    expect(existsSync(join(folder, 'kubeconfig.yaml'))).toBe(false);
    expect(await k3sKubeconfig(place, commands)).toContain('server: https://127.0.0.1:40123');
    expect(await k3sKubeconfig(place, commands)).toContain('client-key-data: a2V5');
  });
});
