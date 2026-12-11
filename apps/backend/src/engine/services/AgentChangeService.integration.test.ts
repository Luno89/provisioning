import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { agentChangeServiceBehaviour } from '../testing/agent-change-service-behaviour.js';

agentChangeServiceBehaviour(await emptiedEachTime());
