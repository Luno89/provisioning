import { describe, expect, it } from 'vitest';
import { koalaHeldOf, koalaHereFile, koalaHereText } from './koala-here.js';

describe('the file that says which Koala a machine holds', () => {
  it('reads back the Koala its agent put on the machine, and when it became ready', () => {
    const held = { instanceId: 'inst-1', installId: 'install-7', readyAt: '2026-12-18T10:00:00.000Z' };
    expect(koalaHeldOf(koalaHereText(held))).toEqual(held);
  });

  it('reads a Koala still being put on as held but not ready', () => {
    const held = { instanceId: 'inst-1', installId: 'install-7' };
    expect(koalaHeldOf(koalaHereText(held))).toEqual(held);
  });

  it('takes a file naming only the Koala, as one with no install of it known, never as ready', () => {
    expect(koalaHeldOf('inst-1\n')).toEqual({ instanceId: 'inst-1' });
  });

  it('takes an empty file as holding no Koala', () => {
    expect(koalaHeldOf('  \n')).toBeUndefined();
  });

  it('lives in the person\'s data folder, under XDG_DATA_HOME when it is set', () => {
    expect(koalaHereFile({ XDG_DATA_HOME: '/home/someone/data' })).toBe('/home/someone/data/koala/koala-here');
  });
});
