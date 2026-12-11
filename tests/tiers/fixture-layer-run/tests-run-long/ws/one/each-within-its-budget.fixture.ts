import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const started = process.env.FIXTURE_STARTED_IN;
if (started) appendFileSync(started, `${process.pid}\n`);

describe('tests each within their own budget', () => {
  it.each(Array.from({ length: 40 }, (_, at) => at))('takes most of a second, number %i', async () => {
    await new Promise((done) => setTimeout(done, 700));
    expect(true).toBe(true);
  });
});
