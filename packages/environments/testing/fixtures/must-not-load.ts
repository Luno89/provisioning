import { registerDescription } from '../../src/registry.js';

registerDescription('must-not-load', () => {
  throw new Error('this module was loaded from a record, which no record may make happen');
});
