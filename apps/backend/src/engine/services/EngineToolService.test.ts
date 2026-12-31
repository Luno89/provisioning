import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { engineToolServiceBehaviour } from '../testing/engine-tool-service-behaviour.js';

engineToolServiceBehaviour(async () => memoryDatabase());
