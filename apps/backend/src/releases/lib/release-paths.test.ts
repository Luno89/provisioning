import { describe, it, expect } from 'vitest';
import { browserTestsOnly, changedPaths, globPattern, releaseDecision, releasePathsProblem, testsOnlyNote } from './release-paths.js';

describe('the paths an app is built from', () => {
  it('match a file, a folder at any depth, and a name pattern', () => {
    expect(globPattern('Dockerfile').test('Dockerfile')).toBe(true);
    expect(globPattern('Dockerfile').test('docs/Dockerfile')).toBe(false);
    expect(globPattern('addons/**').test('addons/shop/models/order.py')).toBe(true);
    expect(globPattern('addons/**').test('addons.md')).toBe(false);
    expect(globPattern('**/*.py').test('a/b/c.py')).toBe(true);
    expect(globPattern('**/*.py').test('c.py')).toBe(true);
    expect(globPattern('package*.json').test('package-lock.json')).toBe(true);
    expect(globPattern('src/*.ts').test('src/deep/a.ts')).toBe(false);
  });

  it('run on RE2, so a person\'s glob of many stars decides at once', () => {
    const decision = releaseDecision([`${'a'.repeat(200)}.md`], [`${'*'.repeat(30)}x`], 'abcdef123');

    expect(decision).toMatchObject({ release: false });
  });

  it('are compared between two commits by what each file holds', () => {
    const before = new Map([['PLAN.md', 'a'], ['addons/x.py', 'b'], ['gone.txt', 'c']]);
    const after = new Map([['PLAN.md', 'a2'], ['addons/x.py', 'b'], ['new.md', 'd']]);
    expect(changedPaths(before, after)).toEqual(['PLAN.md', 'gone.txt', 'new.md']);
  });
});

describe('whether a build is released', () => {
  const odoo = ['Dockerfile', 'addons/**', 'deploy/chart/**'];

  it('is released when anything the app is built from changed, or when the type says nothing about it', () => {
    expect(releaseDecision(['PLAN.md', 'addons/shop/__manifest__.py'], odoo, 'abcdef123')).toEqual({ release: true });
    expect(releaseDecision(['PLAN.md'], undefined, 'abcdef123')).toEqual({ release: true });
    expect(releaseDecision(['PLAN.md'], [], 'abcdef123')).toEqual({ release: true });
  });

  it('is not released when only other files changed, and says which', () => {
    expect(releaseDecision(['PLAN.md', 'README.md'], odoo, 'abcdef1234')).toEqual({ release: false, reason: 'only PLAN.md, README.md changed since abcdef12, none of which the app is built from' });
    expect(releaseDecision(['a', 'b', 'c', 'd', 'e', 'f', 'g'], odoo, 'abcdef1234')).toEqual({ release: false, reason: 'only a, b, c, d, e and 2 more changed since abcdef12, none of which the app is built from' });
    expect(releaseDecision([], odoo, 'abcdef1234')).toEqual({ release: false, reason: 'nothing changed since abcdef12' });
  });

  it('takes only relative paths inside the repository', () => {
    expect(releasePathsProblem(['src/**', 'Dockerfile'])).toBeNull();
    expect(releasePathsProblem('src/**')).toMatch(/must be a list/);
    expect(releasePathsProblem(['/etc/passwd'])).toMatch(/must be relative/);
    expect(releasePathsProblem(['../x'])).toMatch(/must be relative/);
    expect(releasePathsProblem([''])).toMatch(/has to be a path/);
  });
});

describe('a push that changes only the browser tests', () => {
  it('is one whose every changed path is under e2e/ or is the Playwright config', () => {
    expect(browserTestsOnly(['e2e/saves-a-contact.spec.ts'])).toBe(true);
    expect(browserTestsOnly(['e2e/helpers/odoo.ts', 'playwright.config.ts'])).toBe(true);
    expect(browserTestsOnly(['e2e/a.spec.ts', 'addons/shop/models/order.py'])).toBe(false);
    expect(browserTestsOnly(['e2e.md'])).toBe(false);
    expect(browserTestsOnly([])).toBe(false);
  });

  it('says on the build where its tests ran, or that they run with the next release', () => {
    expect(testsOnlyNote({ ranOn: 'abcdef1234567' })).toBe('only browser tests changed, and they ran on the waiting preview of abcdef12');
    expect(testsOnlyNote({ since: 'fedcba9876543' })).toBe('only browser tests changed since fedcba98, and nothing waits in preview to run them on; they run with the next release');
    expect(testsOnlyNote({ waiting: 'abcdef1234567', but: 'its browser tests are still running, so it cannot be tested again yet' }))
      .toBe('only browser tests changed; the waiting preview of abcdef12 takes them, but its browser tests are still running, so it cannot be tested again yet: Run tests again on its card runs them');
  });
});
