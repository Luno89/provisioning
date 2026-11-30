import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { runStep, stepVm } from '../lib/root-steps.js';
import { shellRan, traceInto } from '../coupling/shell-trace.js';

describe('the lines a step runs inside its VM', () => {
  let vm: DisposableVm;
  let dir: string;
  beforeAll(async () => { vm = await stepVm('step-tracing'); dir = mkdtempSync(join(tmpdir(), 'step-trace-')); });
  afterAll(async () => {
    await vm?.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reach the coupler as this repo\'s lines, as a script run on this computer does', async () => {
    const restore = traceInto(dir);
    try {
      const ran = await runStep(vm, 'scripts/root-node/almalinux.sh', {}, ['/etc/os-release']);
      expect(ran.code, ran.out).toBe(0);
      const lines = shellRan(join(dir, 'run.trace'));
      expect(Object.keys(lines)).toContain('scripts/root-node/almalinux.sh');
      expect(lines['scripts/root-node/almalinux.sh']!.length).toBeGreaterThan(0);
    } finally {
      restore();
    }
  });
});
