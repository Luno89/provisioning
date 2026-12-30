import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps what the record of failures held while the run was still going', () => {
  const failures = process.env.KOALA_GATE_FAILURES;
  appendFileSync(process.env.FIXTURE_ORDER_IN!, 'b-reads\n');
  if (process.env.FIXTURE_SEEN_IN) appendFileSync(process.env.FIXTURE_SEEN_IN, failures && existsSync(failures) ? readFileSync(failures, 'utf8') : 'none');
  expect(process.env.FIXTURE_ORDER_IN).toBeDefined();
});
