import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Owed } from '../lib/owed.js';
import { layersOfStep, startByHand, startLongRun, type ByHand, type LongRun } from './failed-first.js';

const failed = (file: string): Owed => ({ file, at: '2026-12-30T01:00:00.000Z', why: 'broke' });
const UNIT = failed('apps/backend/src/a.test.ts');
const CONTAINER = failed('apps/backend/src/b.container.test.ts');

function started(more: Partial<LongRun>, passes = true): { said: string; ran: string[][]; start: ReturnType<typeof startLongRun> } {
  const said: string[] = [];
  const ran: string[][] = [];
  const start = startLongRun({ what: 'ship', asked: false, standing: { branch: 'main', open: [], owed: [] }, rerun: (files) => { ran.push([...files]); return passes; }, say: (line) => { said.push(line); }, ...more });
  return { said: said.join('\n'), ran, start };
}

describe('a run started by hand', () => {
  const clean = { branch: 'main', open: [], owed: [] };
  const began = (env: NodeJS.ProcessEnv, more: Partial<LongRun> = {}, passes = true): { env: NodeJS.ProcessEnv; ran: string[][] } => {
    const ran: string[][] = [];
    startByHand({ what: 'the unit layer', asked: false, standing: () => clean, rerun: (files) => { ran.push([...files]); return passes; }, say: () => undefined, ...more, ...(more.standing ? { standing: () => more.standing! } : {}) } as ByHand, env);
    return { env, ran };
  };

  it('starts with what failed last time and tells the runs under it whether to stop at the first failure', () => {
    expect(began({}).env).toEqual({ KOALA_STOP_AT_FIRST: '' });
    expect(began({}, { standing: { branch: 'main', open: [UNIT], owed: [UNIT] } })).toEqual({ env: { KOALA_STOP_AT_FIRST: '1' }, ran: [[UNIT.file]] });
  });

  it('leaves it to the gate, or to the run that started it, which has already done so', () => {
    const standing = { branch: 'main', open: [UNIT], owed: [UNIT] };
    expect(began({ KOALA_GATE_FAILURES: '/x' }, { standing })).toEqual({ env: { KOALA_GATE_FAILURES: '/x' }, ran: [] });
    expect(began({ KOALA_STOP_AT_FIRST: '' }, { standing })).toEqual({ env: { KOALA_STOP_AT_FIRST: '' }, ran: [] });
  });

  it('ends there, saying why, while one still fails', () => {
    expect(() => began({}, { standing: { branch: 'main', open: [UNIT], owed: [UNIT] } }, false)).toThrow(/still fails alone, so nothing long was started/);
  });
});

describe('npm run test, which runs every layer in order', () => {
  it('runs what failed last time before its first layer', () => {
    const { scripts } = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts.test).toMatch(/^tsx tests\/tiers\/failed-first\.ts && npm run test:unit && /);
  });
});

describe('the start of a long run', () => {
  it('reruns nothing and stops at the end of a layer when no failure stands on the record', () => {
    const { ran, start, said } = started({});
    expect(ran).toEqual([]);
    expect(start).toEqual({ stopAtFirst: false });
    expect(said).toContain('ship runs each layer to its end and tells every failure as it happens');
  });

  it('runs exactly the files that failed before anything long, says why, and then stops at the first new failure', () => {
    const { ran, start, said } = started({ standing: { branch: 'main', open: [UNIT, CONTAINER], owed: [UNIT, CONTAINER] } });
    expect(ran).toEqual([[UNIT.file, CONTAINER.file]]);
    expect(said).toContain('2 test files failed on the last run of main and have not passed on this code since');
    expect(said).toContain('they run alone first, before anything long');
    expect(start).toEqual({ stopAtFirst: true });
    expect(said).toContain('ship stops at the first file that fails, since it started with failures on record');
  });

  it('goes no further while one still fails', () => {
    const { start } = started({ standing: { branch: 'main', open: [UNIT], owed: [UNIT] } }, false);
    expect(start).toEqual({ stillFailing: `what failed on the last run of main still fails alone, so nothing long was started: fix it, and run it alone with cd apps/backend && npx vitest run --project unit src/a.test.ts` });
  });

  it('does not repeat a file that already passed on this code, and still stops at the first new failure', () => {
    const { ran, start } = started({ standing: { branch: 'main', open: [UNIT], owed: [] } });
    expect(ran).toEqual([]);
    expect(start).toEqual({ stopAtFirst: true });
  });

  it('looks only at the layers it is about to run', () => {
    const { ran } = started({ layers: ['unit'], standing: { branch: 'main', open: [UNIT, CONTAINER], owed: [UNIT, CONTAINER] } });
    expect(ran).toEqual([[UNIT.file]]);
    expect(started({ layers: ['unit'], standing: { branch: 'main', open: [CONTAINER], owed: [CONTAINER] } })).toMatchObject({ ran: [], start: { stopAtFirst: false } });
  });

  it('stops at the first failure when asked, whatever the record holds', () => {
    const { start, said } = started({ asked: true });
    expect(start).toEqual({ stopAtFirst: true });
    expect(said).toContain('ship stops at the first file that fails, as --stop-at-first-failure asks');
  });

  it('takes a gate step\'s own layers: the unit step its own, the gather every one, a quick step none', () => {
    expect(layersOfStep('test:unit')).toEqual(['unit']);
    expect(layersOfStep('test:integration:coupled')).toBeUndefined();
    expect(layersOfStep('lint')).toEqual([]);
  });
});
