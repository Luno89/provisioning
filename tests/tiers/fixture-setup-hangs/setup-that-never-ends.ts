import { createServer } from 'node:net';
import { duringSetupStep, namedSetup } from '@koala/environments/testing';

export default namedSetup('a setup that never ends', () => duringSetupStep('waiting for something that never comes', () => new Promise<void>(() => { createServer().listen(0, '127.0.0.1'); })));
