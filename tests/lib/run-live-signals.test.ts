import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { forwardStops } from './run-live-signals.js';

describe('a live suite stopped through its wrapper', () => {
  it('hears each Ctrl-C and stop the wrapper is sent, so it tears down its own machines', () => {
    const wrapper = new EventEmitter();
    const sent: string[] = [];
    forwardStops(wrapper, { kill: (signal) => { sent.push(String(signal)); return true; } });
    wrapper.emit('SIGINT');
    wrapper.emit('SIGTERM');
    expect(sent).toEqual(['SIGINT', 'SIGTERM']);
  });
});

describe('a live suite that was stopped', () => {
  it('tells which stop came first, so the run is recorded as stopped', () => {
    const wrapper = new EventEmitter();
    const stoppedBy = forwardStops(wrapper, { kill: () => true });
    expect(stoppedBy()).toBeUndefined();
    wrapper.emit('SIGTERM');
    wrapper.emit('SIGINT');
    expect(stoppedBy()).toBe('SIGTERM');
  });
});
