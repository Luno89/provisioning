import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { agentVersionsBehaviour } from '../testing/agent-versions-behaviour.js';

agentVersionsBehaviour(await emptiedEachTime());
