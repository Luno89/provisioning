import { describe, expect, it } from 'vitest';
import type { JoinContext } from '../context.js';
import { activeSince, plistText, unitText } from './service.js';

describe('when the machine\'s service last started, as systemctl says it', () => {
  it('reads the UTC time systemd 247 and later print, in seconds', () => {
    expect(activeSince('Mon 2026-11-30 17:51:02 UTC')).toBe(Date.UTC(2026, 10, 30, 17, 51, 2) / 1000);
  });

  it('is unknown when systemd names no time', () => {
    expect(activeSince('')).toBeUndefined();
    expect(activeSince('n/a')).toBeUndefined();
  });
});

describe('how the machine\'s service runs its agent', () => {
  const ctx = { node: '/k/node', agentDir: '/k/machine', folder: '/home/bo/koala', host: { home: '/home/bo', env: { PATH: '/usr/bin' } } } as unknown as JoinContext;

  it('runs Node trusting the authorities the machine trusts, so a Koala whose certificate the machine was told to trust is reached', () => {
    expect(unitText(ctx)).toContain('ExecStart=/k/node --use-system-ca /k/machine/agent.mjs');
    expect(plistText(ctx)).toContain('<string>/k/node</string><string>--use-system-ca</string><string>/k/machine/agent.mjs</string>');
  });
});
