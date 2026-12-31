import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { agentServiceBehaviour } from '../testing/agent-service-behaviour.js';

agentServiceBehaviour(async () => memoryDatabase());
