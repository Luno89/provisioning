import { homedir, userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';

describe('what a test\'s programs are started with', () => {
  it('is a home of the test\'s own, where npm, which would find no trace of having asked, does not ask its registry for a newer npm', () => {
    expect(homedir()).not.toBe(userInfo().homedir);
    expect(process.env.npm_config_update_notifier).toBe('false');
  });
});
