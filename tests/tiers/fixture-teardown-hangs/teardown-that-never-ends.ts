import { createServer } from 'node:net';
import { namedSetup } from '@koala/environments/testing';

export default namedSetup('a setup whose teardown never ends', () => () => new Promise<void>(() => { createServer().listen(0, '127.0.0.1'); }));
