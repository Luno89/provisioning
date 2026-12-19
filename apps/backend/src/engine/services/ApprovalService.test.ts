import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { approvalServiceBehaviour } from '../testing/approval-service-behaviour.js';

approvalServiceBehaviour(async () => memoryDatabase());
