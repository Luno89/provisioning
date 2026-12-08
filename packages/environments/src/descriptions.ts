import { registerDescription, type WorldContext } from './registry.js';
import './mongo/mongo.js';
import { TEMPORAL_DESCRIPTION, temporalDescription } from './temporal/temporal.js';

registerDescription(TEMPORAL_DESCRIPTION, temporalDescription<WorldContext>);
