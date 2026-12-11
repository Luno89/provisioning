import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { agentChangeServiceBehaviour } from '../testing/agent-change-service-behaviour.js';

agentChangeServiceBehaviour(async () => memoryDatabase());
