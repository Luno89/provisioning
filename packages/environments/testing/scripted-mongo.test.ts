import { mongoContract } from './mongo-contract.js';
import { scriptedMongod } from './scripted-mongo.js';

let port = 27900;

mongoContract('a scripted mongod', async ({ replSet }) => {
  port += 1;
  const mongod = scriptedMongod({ port, ...(replSet === undefined ? {} : { replSet }) });
  return { port, client: () => mongod.clientFor(`mongodb://127.0.0.1:${port}/`) };
});
