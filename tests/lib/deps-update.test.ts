import { describe, expect, it } from 'vitest';
import { beforeOf, lineOf, lineOfRange, linesOverridesReach, newestBefore, overridesTaking, updatePlan, withoutLockedCopies } from './deps-update.js';

const now = new Date('2026-12-19T12:00:00.000Z');
const twoWeeksAgo = new Date('2026-12-05T12:00:00.000Z');

describe('the day deps:update takes releases up to', () => {
  it('is two weeks back unless --before names an earlier day', () => {
    expect(beforeOf(['ws'], now)).toEqual({ before: twoWeeksAgo, named: ['ws'] });
    expect(beforeOf(['--before', '2026-11-30', 'ws', 'qs'], now)).toEqual({ before: new Date('2026-11-30T00:00:00.000Z'), named: ['ws', 'qs'] });
  });

  it('refuses a day later than two weeks back, and a day it cannot read', () => {
    expect(() => beforeOf(['--before', '2026-12-18', 'ws'], now)).toThrow(/2026-12-05/);
    expect(() => beforeOf(['--before', 'soon', 'ws'], now)).toThrow(/soon/);
    expect(() => beforeOf(['ws', '--before'], now)).toThrow(/--before/);
  });

  it('is handed to npm itself, so nothing npm resolves for a named package is newer either', () => {
    const before = '--before=2026-12-05T12:00:00.000Z';
    const builds = ['apps/local-agent/scripts/bundle-machine.mjs'];
    expect(updatePlan([], new Set(), twoWeeksAgo)).toEqual({ forget: [], runs: [['update', before], ['ci']], builds });
    expect(updatePlan(['ws', 'qs'], new Set(), twoWeeksAgo)).toEqual({ forget: [], runs: [['update', 'ws', 'qs', before], ['ci']], builds });
    expect(updatePlan(['mailauth'], new Set(['mailauth']), twoWeeksAgo)).toEqual({ forget: ['mailauth'], runs: [['install', before], ['ci']], builds });
  });

  it('places a package a workspace names anew from its manifest, and moves an override-only package with npm update, which applies a changed override', () => {
    expect(updatePlan(['mailauth', 'ws'], new Set(['mailauth']), twoWeeksAgo).runs).toEqual([
      ['install', '--before=2026-12-05T12:00:00.000Z'],
      ['update', 'ws', '--before=2026-12-05T12:00:00.000Z'],
      ['ci'],
    ]);
  });

  it('ends by installing the lockfile it made from nothing, so what is judged is that lockfile and not what an incremental install left on disk', () => {
    expect(updatePlan(['vite'], new Set(['vite']), twoWeeksAgo).runs.at(-1)).toEqual(['ci']);
  });

  it('then builds the machine agent\'s bundle from that lockfile, which refuses a bundle npm ci on a machine would refuse, since an override changes what the machine installs too', () => {
    expect(updatePlan([], new Set(), twoWeeksAgo).builds).toEqual(['apps/local-agent/scripts/bundle-machine.mjs']);
    expect(updatePlan(['ws'], new Set(), twoWeeksAgo).builds).toEqual(['apps/local-agent/scripts/bundle-machine.mjs']);
  });
});

describe('the lockfile npm resolves a named package from again', () => {
  it('forgets every copy of it an override or a range reaches with everything nested under that copy, so npm places it anew under the overrides, and keeps a bundled copy and everything else', () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        '': { name: 'nowrinkles' },
        'node_modules/mailauth': { version: '8.0.4' },
        'apps/backend/node_modules/mailauth': { version: '8.0.3' },
        'node_modules/mailauth/node_modules/commander': { version: '14.0.3' },
        'node_modules/cdktf/node_modules/mailauth': { version: '8.0.1', inBundle: true },
        'node_modules/joi': { version: '18.3.0' },
      },
    };
    expect(withoutLockedCopies(lock, ['mailauth'])).toEqual({
      lockfileVersion: 3,
      packages: {
        '': { name: 'nowrinkles' },
        'node_modules/cdktf/node_modules/mailauth': { version: '8.0.1', inBundle: true },
        'node_modules/joi': { version: '18.3.0' },
      },
    });
  });
});

describe('the newest release of a line published before the day', () => {
  const times = {
    created: '2011-11-08T00:00:00.000Z',
    modified: '2026-12-18T00:00:00.000Z',
    '7.5.13': '2026-01-10T00:00:00.000Z',
    '7.5.14': '2026-11-12T00:00:00.000Z',
    '7.5.16': '2026-12-18T00:00:00.000Z',
    '8.23.1': '2026-11-27T00:00:00.000Z',
    '8.24.0-beta.1': '2026-11-01T00:00:00.000Z',
  };

  it('stays in its line and takes nothing published after the day', () => {
    expect(newestBefore(times, '7', twoWeeksAgo)).toEqual({ version: '7.5.14', publishedAt: '2026-11-12T00:00:00.000Z' });
    expect(newestBefore(times, '8', twoWeeksAgo)).toEqual({ version: '8.23.1', publishedAt: '2026-11-27T00:00:00.000Z' });
    expect(newestBefore(times, '9', twoWeeksAgo)).toBeUndefined();
  });

  it('counts a 0.x minor as its own line, as npm\'s caret does', () => {
    const zero = { '0.8.13': '2026-01-01T00:00:00.000Z', '0.8.15': '2026-08-21T00:00:00.000Z', '0.9.12': '2026-08-21T00:00:00.000Z' };
    expect(newestBefore(zero, '0.8', twoWeeksAgo)?.version).toBe('0.8.15');
    expect(lineOf('0.9.10')).toBe('0.9');
    expect(lineOf('8.21.3')).toBe('8');
    expect(lineOfRange('^10.5.0')).toBe('10');
    expect(lineOfRange('~0.23.5')).toBe('0.23');
  });
});

describe('what an override says', () => {
  it('reaches each line the lockfile holds, but not a copy bundled inside its parent, which no override reaches', () => {
    expect(linesOverridesReach([
      { version: '8.21.3', bundled: false },
      { version: '7.5.13', bundled: false },
      { version: '8.23.1', bundled: false },
      { version: '2.0.1', bundled: true },
    ])).toEqual(['7', '8']);
  });

  it('holds each line to the fixed release and lets it move with patches, never moving one line onto another', () => {
    expect(overridesTaking({ 'fast-xml-parser@^5': '~5.12.1', ws: '7.5.13' }, 'ws', [{ line: '7', version: '7.5.14' }, { line: '8', version: '8.23.1' }]))
      .toEqual({ 'fast-xml-parser@^5': '~5.12.1', 'ws@^7': '~7.5.14', 'ws@^8': '~8.23.1' });
  });

  it('names the newest line first, since npm applies the first key a range matches and a range spanning lines must land on the newest it accepts', () => {
    expect(Object.entries(overridesTaking({}, 'zod', [{ line: '3', version: '3.25.76' }, { line: '4', version: '4.6.7' }])))
      .toEqual([['zod@^4', '~4.6.7'], ['zod@^3', '~3.25.76']]);
  });

  it('keeps an override of another line of the same package', () => {
    expect(overridesTaking({ 'qs@^5': '~5.2.1', 'qs@^6': '~6.15.0' }, 'qs', [{ line: '6', version: '6.16.2' }]))
      .toEqual({ 'qs@^5': '~5.2.1', 'qs@^6': '~6.16.2' });
  });
});
