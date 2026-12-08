import { registerDescription, type WorldContext } from '@koala/provision/testing';
import { MONGO_DESCRIPTION, mongoDescription } from './src/platform/wiring/mongo.js';

const described = mongoDescription<WorldContext>;

export default function setup(): void {
  registerDescription(MONGO_DESCRIPTION, described);
}
