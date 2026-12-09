import { guardDependencyStarts } from './own-dependencies.js';
import { namedSetup } from '@koala/environments/testing';

export default namedSetup('the guard on starting dependencies', (): void => {
  guardDependencyStarts();
});
