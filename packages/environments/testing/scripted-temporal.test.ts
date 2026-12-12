import { scriptedTemporal } from './scripted-temporal.js';
import { temporalContract } from './temporal-contract.js';

const AT = { address: '127.0.0.1:7298', namespace: 'koala', tlsDir: '/nowhere', key: () => 'k'.repeat(64) };

const temporal = scriptedTemporal();

temporalContract('a scripted Temporal', () => temporal.connect(AT));
