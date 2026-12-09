import { runStamp } from '@koala/environments';
import { expect, inject, it } from 'vitest';

it('knows its run\'s stamp, the one its setups knew when they were loaded', () => {
  expect(inject('stampAtImport')).toBe(runStamp(process.env));
});
