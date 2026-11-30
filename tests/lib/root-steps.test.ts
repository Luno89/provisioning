import { describe, expect, it } from 'vitest';
import { mappedTrace } from './root-steps.js';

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
