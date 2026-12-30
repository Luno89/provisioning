import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeRunner } from '../../platform/index.js';
import { refusingOutsideCalls, type OutsideCalls } from './outside-calls.js';

let outside: OutsideCalls;
beforeAll(async () => { outside = await refusingOutsideCalls(); });
afterAll(async () => { await outside.stop(); });

const asks = (program: string) => nodeRunner.run({ command: process.execPath, args: ['-e', program], env: { ...outside.env } });

describe('a program whose way out is refused and written down', () => {
  it('is refused, with the host it asked for kept, whether it asks through https or fetch', async () => {
    const viaHttps = await asks('require("https").get("https://checkpoint.example.test/v1").on("error", () => console.log("refused"))');
    expect(viaHttps.stdout, viaHttps.stderr).toBe('refused\n');
    const viaFetch = await asks('fetch("https://crashes.example.test/").catch(() => console.log("refused"))');
    expect(viaFetch.stdout, viaFetch.stderr).toBe('refused\n');
    expect(outside.asked).toEqual(['checkpoint.example.test:443', 'crashes.example.test:443']);
  });

  it('still reaches this computer itself, unrecorded', async () => {
    const before = outside.asked.length;
    const own = await asks('const s = require("http").createServer((_, r) => r.end("here")).listen(0, "127.0.0.1", async () => { console.log(await (await fetch("http://127.0.0.1:" + s.address().port)).text()); s.close(); })');
    expect(own.stdout, own.stderr).toBe('here\n');
    expect(outside.asked).toHaveLength(before);
  });
});
