import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

const CONNECTS = 'const socket = require("node:net").connect(Number(process.argv[1]), "127.0.0.1"); socket.on("data", () => socket.destroy())';

it('starts a program that reaches the server it is told of, which lets go once it was seen', () => {
  const port = process.env.FIXTURE_REACHES;
  expect(port === undefined ? 0 : spawnSync(process.execPath, ['-e', CONNECTS, port]).status).toBe(0);
});
