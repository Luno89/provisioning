import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Command } from '@koala/provision';
import { fakeCommands } from '@koala/provision/testing';
import { K3S_IMAGE } from './k3s.js';
import { k3sKubeconfig } from '../../testing/k3s-container.js';

const pem = (label: string, body: string): string => Buffer.from(`-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`).toString('base64');
const KEY = pem('EC PRIVATE KEY', 'a2V5');
const written = (key: string): string => `apiVersion: v1\nclusters:\n- cluster:\n    certificate-authority-data: ${pem('CERTIFICATE', 'Y2E=')}\n    server: https://127.0.0.1:6443\n  name: default\nusers:\n- name: default\n  user:\n    client-certificate-data: ${pem('CERTIFICATE', 'Y2VydA==')}\n    client-key-data: ${key}\n`;
const WRITTEN = written(KEY);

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
    expect(await k3sKubeconfig(place, commands)).toContain(`client-key-data: ${KEY}`);
  });

  it('is not kept while a certificate or key in it is cut short, as a copy taken in the middle of k3s\'s write is', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'koala-k3s-kubeconfig-'));
    const place = { image: K3S_IMAGE, name: 'koala-k3s-0000bbbb', folder, port: '40124' };
    const commands = k3sWriting([written(KEY.slice(0, 24)), WRITTEN]);
    await expect(k3sKubeconfig(place, commands)).rejects.toThrow('k3s has not finished writing its kubeconfig in koala-k3s-0000bbbb yet');
    expect(existsSync(join(folder, 'kubeconfig.yaml'))).toBe(false);
    expect(await k3sKubeconfig(place, commands)).toContain(`client-key-data: ${KEY}`);
  });
});
