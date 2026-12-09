import { startWorld } from './world-setup.js';
import { namedSetup } from './setup-step.js';

export default namedSetup('this run\'s world', (): Promise<() => Promise<void>> => {
  return startWorld({});
});
