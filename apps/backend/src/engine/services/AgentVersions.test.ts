import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { agentVersionsBehaviour } from '../testing/agent-versions-behaviour.js';

agentVersionsBehaviour(async () => memoryDatabase());
