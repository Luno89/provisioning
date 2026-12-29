import { describe, expect, it, vi } from 'vitest';
import { until, waiting } from './until.js';

describe('until', () => {
  it('prints the state it is watching while it waits, so a stuck test says what it is stuck on', async () => {
    const printed = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.useFakeTimers();
    let looks = 0;
    try {
      const done = until('every deployment to be failed', async () => { looks += 1; return looks < 13 ? waiting('shop-3f2a1b: deploying') : true; });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await done).toBe(true);
      expect(printed).toHaveBeenCalledWith('    still waiting for every deployment to be failed (shop-3f2a1b: deploying)');
    } finally {
      vi.useRealTimers();
      printed.mockRestore();
    }
  });

  it('never prints what signs someone in, when the state it watches is an address that carries it', async () => {
    const said: string[] = [];
    const printed = vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); });
    vi.useFakeTimers();
    let looks = 0;
    try {
      const done = until('root signed out', async () => { looks += 1; return looks < 13 ? waiting('the page is at http://root.test/oidc/session/end?id_token_hint=made-up-value-0123456789') : true; });
      await vi.advanceTimersByTimeAsync(60_000);
      await done;
    } finally {
      vi.useRealTimers();
      printed.mockRestore();
    }
    expect(said).toContain('    still waiting for root signed out (the page is at http://root.test/oidc/session/end?id_token_hint=<hidden>)');
    expect(said.join('\n')).not.toContain('made-up-value');
  });
});
