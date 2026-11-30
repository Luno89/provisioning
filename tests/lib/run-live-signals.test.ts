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
