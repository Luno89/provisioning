import { registerDescription, type WorldContext } from './registry.js';
import { MONGO_DESCRIPTION, mongoDescription } from './mongo/mongo.js';

registerDescription(MONGO_DESCRIPTION, mongoDescription<WorldContext>);
