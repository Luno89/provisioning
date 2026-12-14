import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { instanceRoutesBehaviour } from '../testing/instance-routes-behaviour.js';

const fresh = await emptiedEachTime();

instanceRoutesBehaviour(() => fresh());
