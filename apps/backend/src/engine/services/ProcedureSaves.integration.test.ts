import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { procedureVersionsBehaviour } from '../testing/procedure-versions-behaviour.js';

procedureVersionsBehaviour(await emptiedEachTime());
