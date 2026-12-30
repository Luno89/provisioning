import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { procedureVersionsBehaviour } from '../testing/procedure-versions-behaviour.js';

procedureVersionsBehaviour(async () => memoryDatabase());
