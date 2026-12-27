import { describe, expect, it } from 'vitest';
import { ResizeDiskActivity } from './ResizeDiskActivity.js';

describe('a resize an earlier Koala began, on the step it scheduled then', () => {
  it('applies nothing and ends for good, telling the person to ask again, so the size they had stays', async () => {
    await expect(ResizeDiskActivity({ name: 'films' })).rejects.toMatchObject({
      nonRetryable: true,
      type: 'ResizeAskedOfEarlierKoala',
      message: 'films was not resized: the resize was asked of an earlier Koala, which applied a size without the app\'s own settings; ask for it again',
    });
  });
});
