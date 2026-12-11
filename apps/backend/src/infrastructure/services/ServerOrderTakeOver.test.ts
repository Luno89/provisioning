import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { serverOrderTakeOverBehaviour } from '../testing/server-order-take-over-behaviour.js';

serverOrderTakeOverBehaviour(async () => memoryDatabase());
