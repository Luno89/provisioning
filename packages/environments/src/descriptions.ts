import { registerDescription, type WorldContext } from './registry.js';
import { MONGO_DESCRIPTION, mongoDescription } from './mongo/mongo.js';
import { TEMPORAL_DESCRIPTION, temporalDescription } from './temporal/temporal.js';

registerDescription(MONGO_DESCRIPTION, mongoDescription<WorldContext>);
registerDescription(TEMPORAL_DESCRIPTION, temporalDescription<WorldContext>);
