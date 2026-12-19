import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { approvalServiceBehaviour } from '../testing/approval-service-behaviour.js';

approvalServiceBehaviour(await emptiedEachTime());
