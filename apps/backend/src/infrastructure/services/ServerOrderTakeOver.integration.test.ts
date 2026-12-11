import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { serverOrderTakeOverBehaviour } from '../testing/server-order-take-over-behaviour.js';

serverOrderTakeOverBehaviour(await emptiedEachTime());
