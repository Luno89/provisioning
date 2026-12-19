import { AssertionError } from 'node:assert';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { pacedBy, PROBE_FIRST_MS, PROBE_MOST_MS, untilFound, Waiting, waiting, type Pace } from './probed.js';
import { Hopeless, type Listener, type Source } from './until.js';

const paused: number[] = [];
const instant = (): Pace => {
  paused.length = 0;
  return pacedBy(async (ms) => { paused.push(ms); });
};

describe('waiting on something that cannot tell, by looking at it', () => {
  it('returns the first answer that is not a state it waits through, keeping a zero and an empty string', async () => {
    let looks = 0;
    expect(await untilFound('a zero', async () => { looks += 1; return looks < 3 ? waiting(`look ${looks}`) : 0; }, undefined, { pace: instant() })).toBe(0);
    expect(looks).toBe(3);
    expect(await untilFound('an empty answer', async () => '', undefined, { pace: instant() })).toBe('');
  });

  it('stops at once when a look answers nothing, false or null, since a look says what it found or the state it waits through', async () => {
    for (const nothing of [undefined, false, null]) {
      await expect(untilFound('root', async () => nothing as unknown as string, undefined, { pace: instant() })).rejects.toThrow('root: a look answered nothing; answer what was found, or waiting(the state it is in)');
    }
  });

  it('says each new state it waits through, once', async () => {
    let looks = 0;
    const said: string[] = [];
    await untilFound('every deployment to be failed', async () => {
      looks += 1;
      return looks < 30 ? waiting(`shop-3f2a1b: ${looks < 20 ? 'deploying' : 'stopping'}`) : true;
    }, undefined, { pace: instant(), say: (_what, state) => { said.push(state); } });
    expect(said).toEqual(['shop-3f2a1b: deploying', 'shop-3f2a1b: stopping']);
  });

  it('ends with the reason the moment what it waits on can never come', async () => {
    let looks = 0;
    await expect(untilFound('the app', async () => { looks += 1; return waiting('deploying'); }, async () => 'the app failed: no image', { pace: instant() })).rejects.toThrow('the app: the app failed: no image (deploying)');
    expect(looks).toBe(1);
    const job = untilFound('the job', async () => waiting('job/seed failed'), async () => 'job/seed failed: its log ends here', { pace: instant() });
    await expect(job).rejects.toThrow(/^the job: job\/seed failed: its log ends here$/);
    await expect(job).rejects.toBeInstanceOf(Hopeless);
  });

  it('looks again after a lost connection or an answer of not there yet, and never after a final one or a hopeless answer', async () => {
    let looks = 0;
    expect(await untilFound('root', async () => {
      looks += 1;
      if (looks === 1) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      if (looks === 2) throw Object.assign(new Error('missing'), { response: { status: 404 } });
      if (looks === 3) throw Object.assign(new Error('busy'), { response: { status: 503 } });
      return 'up';
    }, undefined, { pace: instant() })).toBe('up');
    let fetched = 0;
    expect(await untilFound('Tempo through a port-forward not listening yet', async () => {
      fetched += 1;
      if (fetched === 1) throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:44419'), { code: 'ECONNREFUSED' }) });
      return 'up';
    }, undefined, { pace: instant() })).toBe('up');
    await expect(untilFound('root', async () => { throw new Hopeless('gone'); }, undefined, { pace: instant() })).rejects.toThrow('gone');
    await expect(untilFound('root', async () => { throw Object.assign(new Error('refused'), { response: { status: 401 } }); }, undefined, { pace: instant() })).rejects.toThrow('refused');
  });

  it('stops at once on a mistake in what it looks at or a failed assertion, handing on the error itself', async () => {
    await expect(untilFound('root', async () => { throw new TypeError('Cannot read properties of undefined'); }, undefined, { pace: instant() })).rejects.toThrow(TypeError);
    await expect(untilFound('root', async () => { throw new AssertionError({ message: 'wrong shape' }); }, undefined, { pace: instant() })).rejects.toBeInstanceOf(AssertionError);
  });

  it('keeps waiting while its end cannot be read for now, and stops when reading it fails for good', async () => {
    let looks = 0;
    expect(await untilFound('root', async () => { looks += 1; return looks > 1 ? true : waiting('starting'); }, async () => { throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); }, { pace: instant() })).toBe(true);
    await expect(untilFound('root', async () => waiting('starting'), async () => { throw new TypeError('no such field'); }, { pace: instant() })).rejects.toThrow('no such field');
  });

  it('looks again after short pauses growing to longer ones, and never stops on a count', async () => {
    let looks = 0;
    expect(await untilFound('a slow thing', async () => { looks += 1; return looks > 30 ? 'there' : waiting('not there'); }, undefined, { pace: instant() })).toBe('there');
    expect(paused).toHaveLength(30);
    const steps = paused.map((_pause, at) => Math.min(PROBE_FIRST_MS * 2 ** at, PROBE_MOST_MS));
    expect(paused.every((pause, at) => pause >= steps[at]! / 2 && pause <= steps[at]!)).toBe(true);
  });

  it('lets the event loop run between looks even when its pause ends at once, so a test\'s time limit can stop a wait that never ends instead of it spinning until memory runs out', async () => {
    let looks = 0;
    let looksWhenATimerRan = -1;
    setTimeout(() => { looksWhenATimerRan = looks; }, 0);
    await expect(untilFound('the node', async () => { looks += 1; return waiting('not yet'); }, async () => (looks >= 1000 ? 'it will never come' : undefined), { pace: instant() })).rejects.toThrow('the node: it will never come');
    expect(looksWhenATimerRan).toBeGreaterThanOrEqual(0);
    expect(looksWhenATimerRan).toBeLessThan(1000);
  });

  it('looks no more once it has ended', async () => {
    let looks = 0;
    await expect(untilFound('the app', async () => { looks += 1; return waiting('deploying'); }, async () => (looks >= 2 ? 'gone' : undefined), { pace: instant() })).rejects.toThrow('gone');
    const after = looks;
    await new Promise((settled) => setImmediate(settled));
    expect(looks).toBe(after);
  });

  it('cannot be handed a look that answers nothing, false or null where it should say the state it waits through: the type refuses it', () => {
    type Look = Parameters<typeof untilFound<true>>[1];
    expectTypeOf<() => Promise<true | undefined>>().not.toExtend<Look>();
    expectTypeOf<() => Promise<boolean>>().not.toExtend<Look>();
    expectTypeOf<() => Promise<true | null>>().not.toExtend<Look>();
    expectTypeOf<() => Promise<true | Waiting>>().toExtend<Look>();
    expect(waiting('deploying')).toEqual(new Waiting('deploying'));
  });
});

const told = (): Source<string> & { say(line: string): void; closed(): boolean } => {
  let listener: Listener<string> | undefined;
  let closed = false;
  const source = ((heard: Listener<string>) => {
    listener = heard;
    return { close: () => { closed = true; } };
  }) as Source<string> & { say(line: string): void; closed(): boolean };
  source.say = (line) => listener?.change(line);
  source.closed = () => closed;
  return source;
};

const heldPace = (): Pace & { asked: Promise<void> } => {
  let asked: () => void = () => undefined;
  const pace = { asked: new Promise<void>((resolve) => { asked = resolve; }), after: () => { asked(); return new Promise<void>(() => undefined); } };
  return pace;
};

describe('waiting on something that cannot tell, while hearing what it says about itself', () => {
  it('asks whether it ended each time it says something, and ends the moment it did, without waiting for the next look', async () => {
    const journal = told();
    const pace = heldPace();
    let ended: string | undefined;
    const done = untilFound('k3s', async () => waiting('its node is not Ready'), async () => ended, { pace }, journal);
    await pace.asked;
    journal.say('k3s.service: Started.');
    ended = 'k3s stopped: no space left';
    journal.say('k3s.service: Failed with result \'exit-code\'.');
    await expect(done).rejects.toThrow(new Hopeless('k3s: k3s stopped: no space left'));
    expect(journal.closed()).toBe(true);
  });

  it('asks whether it ended once at a time, and at most once more after a burst of what it says', async () => {
    const journal = told();
    const pace = heldPace();
    let asks = 0;
    let answer: (why: string | undefined) => void = () => undefined;
    let looked = 0;
    const done = untilFound('k3s', async () => {
      looked += 1;
      return looked > 1 ? true : waiting('starting');
    }, () => {
      asks += 1;
      return asks === 1 ? Promise.resolve(undefined) : new Promise((resolve) => { answer = resolve; });
    }, { pace }, journal);
    await pace.asked;
    for (let line = 0; line < 50; line += 1) journal.say(`k3s.service: Consumed ${line} CPU time`);
    expect(asks).toBe(2);
    answer(undefined);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(asks).toBe(3);
    answer('k3s stopped');
    await expect(done).rejects.toThrow('k3s: k3s stopped');
  });
});

describe('waiting on something that cannot tell, through a connection not open yet', () => {
  it('reads a connection that is not open yet as not yet, even when fetch says so with a TypeError', async () => {
    let looks = 0;
    const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }) });
    expect(await untilFound('root', async () => {
      looks += 1;
      if (looks === 1) throw refused;
      return 'up';
    }, undefined, { pace: instant() })).toBe('up');
  });
});
