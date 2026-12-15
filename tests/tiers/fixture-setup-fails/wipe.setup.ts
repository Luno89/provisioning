import { afterAll } from 'vitest';
import { asSetup } from '@koala/provision/testing/setup-failed';

afterAll(() => asSetup(() => {
  throw new Error('wiping the layer\'s Mongo failed');
}));
