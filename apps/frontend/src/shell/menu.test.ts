import { describe, expect, it } from 'vitest';
import { MENU, barOf, isAt, menuFor, moreOf } from './menu';

const labels = (entries: readonly { label: string }[]) => entries.map((entry) => entry.label);

describe('the menu', () => {
  it('lists Projects above Chat, then Apps, Models and Machines and today\'s other places, with Studio and Settings below the line', () => {
    const owner = menuFor(true);
    expect(labels(owner.filter((entry) => entry.group === 'main'))).toEqual(['Projects', 'Chat', 'Apps', 'Models', 'Machines', 'Infrastructure']);
    expect(MENU.find((entry) => entry.id === 'apps')).toMatchObject({ view: 'apps', path: '/apps', for: 'owner' });
    expect(MENU.find((entry) => entry.id === 'models')).toMatchObject({ view: 'models', path: '/models', for: 'owner' });
    expect(MENU.find((entry) => entry.id === 'machines')).toMatchObject({ view: 'machines', path: '/machines', for: 'owner' });
    expect(labels(owner.filter((entry) => entry.group === 'below'))).toEqual(['Studio', 'Settings']);
    expect(labels(owner)).toEqual(labels(MENU));
  });

  it('offers someone who only works on projects nothing but Projects', () => {
    expect(labels(menuFor(false))).toEqual(['Projects']);
  });

  it('opens Studio on its agents and lists Studio\'s five places under it, each at its own address, Models no longer among them', () => {
    const studio = MENU.find((entry) => entry.id === 'studio');
    expect(studio?.path).toBe('/studio/agents');
    expect(studio?.under?.map((link) => [link.label, link.path])).toEqual([
      ['Agents', '/studio/agents'], ['Tools', '/studio/tools'], ['Procedures', '/studio/procedures'],
      ['Tree Types', '/studio/tree-types'], ['Extensions', '/studio/extensions'],
    ]);
  });

  it('gives every entry and every place under one an id of its own and an address on this Koala', () => {
    const links = MENU.flatMap((entry) => [entry, ...(entry.under ?? [])]);
    expect(new Set(links.map((link) => link.id)).size).toBe(links.length);
    for (const link of links) expect(link.path, link.label).toMatch(/^\/[a-z-]+(\/[a-z-]+)?$/);
  });
});

describe('the menu on a phone', () => {
  it('puts the first places on the bar and the rest under More, losing none', () => {
    const owner = menuFor(true);
    expect(labels(barOf(owner))).toEqual(['Projects', 'Chat', 'Apps']);
    expect(labels(moreOf(owner))).toEqual(['Models', 'Machines', 'Infrastructure', 'Studio', 'Settings']);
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
  const entry = (id: string) => MENU.flatMap((one) => [one, ...(one.under ?? [])]).find((link) => link.id === id)!;

  it('is an entry when the address is the entry\'s or beneath it', () => {
    expect(isAt(entry('chat'), { pathname: '/chat' })).toBe(true);
    expect(isAt(entry('chat'), { pathname: '/chat/c-1' })).toBe(true);
    expect(isAt(entry('projects'), { pathname: '/projects/tree/t-1/board' })).toBe(true);
    expect(isAt(entry('projects'), { pathname: '/chat' })).toBe(false);
    expect(isAt(entry('machines'), { pathname: '/machinery' })).toBe(false);
    for (const pathname of ['/machines', '/machines/add', '/machines/rent', '/machines/desk/details']) expect(isAt(entry('machines'), { pathname }), pathname).toBe(true);
    for (const pathname of ['/apps', '/apps/books/logs', '/apps/new', '/apps/new/immich']) expect(isAt(entry('apps'), { pathname }), pathname).toBe(true);
    expect(isAt(entry('infrastructure'), { pathname: '/apps/books' })).toBe(false);
    for (const pathname of ['/models', '/models/run', '/models/run/machine-desk']) expect(isAt(entry('models'), { pathname }), pathname).toBe(true);
  });

  it('is Studio on any of Studio\'s places, and the one place among the six', () => {
    expect(isAt(entry('studio'), { pathname: '/studio/tools' })).toBe(true);
    expect(isAt(entry('studio/tools'), { pathname: '/studio/tools' })).toBe(true);
    expect(isAt(entry('studio/tools'), { pathname: '/studio/tools/web-search' })).toBe(true);
    expect(isAt(entry('studio/agents'), { pathname: '/studio/tools' })).toBe(false);
  });
});
