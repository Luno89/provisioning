import { describe, expect, it } from 'vitest';
import { monitorRefusal } from './vm-monitor.js';

describe('what QEMU\'s monitor answered a command', () => {
  it('is nothing to report when the command only echoed and came back to the prompt', () => {
    expect(monitorRefusal('QEMU 9.2 monitor\r\n(qemu) savevm stage-1\r\n(qemu) ', 'savevm stage-1')).toBeUndefined();
  });

  it('is the monitor\'s own words when it refused', () => {
    expect(monitorRefusal('(qemu) loadvm stage-9\r\nError: Snapshot \'stage-9\' does not exist in one or more devices\r\n(qemu) ', 'loadvm stage-9')).toBe('Error: Snapshot \'stage-9\' does not exist in one or more devices');
    expect(monitorRefusal('(qemu) loadvm x\r\n\u001b[K\u001b[DError: Snapshot \'x\' does not exist in one or more devices\r\n(qemu) ', 'loadvm x')).toBe('Error: Snapshot \'x\' does not exist in one or more devices');
    expect(monitorRefusal('(qemu) hostfwd_add tcp:127.0.0.1:1-:2\r\nCould not set up host forwarding rule\r\n(qemu) ', 'hostfwd_add tcp:127.0.0.1:1-:2')).toBe('Could not set up host forwarding rule');
  });
});
