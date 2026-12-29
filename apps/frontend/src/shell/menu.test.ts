import { describe, expect, it } from 'vitest';
import { MENU, barOf, isAt, menuFor, moreOf } from './menu';

const labels = (entries: readonly { label: string }[]) => entries.map((entry) => entry.label);

describe('the menu', () => {
  it('lists Home first, Projects above Chat, then Apps, Models and Machines, with Agents and Settings below the line, and no Infrastructure', () => {
    const owner = menuFor(true);
    expect(labels(owner.filter((entry) => entry.group === 'main'))).toEqual(['Home', 'Projects', 'Chat', 'Apps', 'Models', 'Machines']);
    expect(MENU.find((entry) => entry.id === 'home')).toMatchObject({ view: 'home', path: '/home', for: 'owner' });
    expect(MENU.find((entry) => entry.id === 'apps')).toMatchObject({ view: 'apps', path: '/apps', for: 'owner' });
    expect(MENU.find((entry) => entry.id === 'models')).toMatchObject({ view: 'models', path: '/models', for: 'owner' });
    expect(MENU.find((entry) => entry.id === 'machines')).toMatchObject({ view: 'machines', path: '/machines', for: 'owner' });
    expect(labels(owner.filter((entry) => entry.group === 'below'))).toEqual(['Agents', 'Settings']);
    expect(labels(owner)).toEqual(labels(MENU));
  });

  it('offers someone who only works on projects nothing but Projects', () => {
    expect(labels(menuFor(false))).toEqual(['Projects']);
  });

  it('has one entry, Agents, where Studio and its five places were, opening at /agents', () => {
    expect(MENU.find((entry) => entry.id === 'agents')).toMatchObject({ label: 'Agents', view: 'agents', path: '/agents', for: 'owner', group: 'below' });
    for (const gone of ['Studio', 'Tools', 'Procedures', 'Tree Types', 'Extensions']) expect(labels(MENU), gone).not.toContain(gone);
  });

  it('gives every entry an id of its own and an address on this Koala', () => {
    expect(new Set(MENU.map((link) => link.id)).size).toBe(MENU.length);
    for (const link of MENU) expect(link.path, link.label).toMatch(/^\/[a-z-]+$/);
  });
});

describe('the menu on a phone', () => {
  it('puts the first places on the bar and the rest under More, losing none', () => {
    const owner = menuFor(true);
    expect(labels(barOf(owner))).toEqual(['Home', 'Projects', 'Chat', 'Apps']);
    expect(labels(moreOf(owner))).toEqual(['Models', 'Machines', 'Agents', 'Settings']);
    expect([...barOf(owner), ...moreOf(owner)]).toHaveLength(owner.length);
  });

  it('leaves room on the bar for More beside its places', () => {
    expect(barOf(menuFor(true)).length).toBeLessThanOrEqual(4);
  });

  it('gives someone who only works on projects a bar with Projects, and nothing under More', () => {
    const collaborator = menuFor(false);
    expect(labels(barOf(collaborator))).toEqual(['Projects']);
    expect(moreOf(collaborator)).toEqual([]);
  });
});

describe('where the person is', () => {
  const entry = (id: string) => MENU.find((link) => link.id === id)!;

  it('is an entry when the address is the entry\'s or beneath it', () => {
    expect(isAt(entry('chat'), { pathname: '/chat' })).toBe(true);
    expect(isAt(entry('chat'), { pathname: '/chat/c-1' })).toBe(true);
    expect(isAt(entry('projects'), { pathname: '/projects/tree/t-1/board' })).toBe(true);
    expect(isAt(entry('projects'), { pathname: '/chat' })).toBe(false);
    expect(isAt(entry('machines'), { pathname: '/machinery' })).toBe(false);
    for (const pathname of ['/machines', '/machines/add', '/machines/rent', '/machines/desk/details']) expect(isAt(entry('machines'), { pathname }), pathname).toBe(true);
    for (const pathname of ['/apps', '/apps/books/logs', '/apps/new', '/apps/new/immich']) expect(isAt(entry('apps'), { pathname }), pathname).toBe(true);
    expect(isAt(entry('home'), { pathname: '/apps/books' })).toBe(false);
    expect(isAt(entry('home'), { pathname: '/home' })).toBe(true);
    expect(isAt(entry('home'), { pathname: '/activity' })).toBe(true);
    for (const pathname of ['/models', '/models/run', '/models/run/machine-desk']) expect(isAt(entry('models'), { pathname }), pathname).toBe(true);
  });

  it('is Agents on any of its tabs and on anything opened in one', () => {
    for (const pathname of ['/agents', '/agents/tools', '/agents/tools/web-search', '/agents/agent/koala/prompt', '/agents/project-types', '/agents/extensions']) expect(isAt(entry('agents'), { pathname }), pathname).toBe(true);
    expect(isAt(entry('agents'), { pathname: '/studio/agents' })).toBe(false);
  });
});
