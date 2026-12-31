import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useShellStore, type ViewName } from '../features/platform/stores/shell';
import * as homeApi from '../features/home/api/home';
import * as talkApi from '../features/projects/api/talk';
import PhoneBar from './PhoneBar';

vi.mock('../features/home/api/home', async (importOriginal) => ({ ...(await importOriginal<typeof homeApi>()), getHome: vi.fn() }));
vi.mock('../features/projects/api/talk', async (importOriginal) => ({ ...(await importOriginal<typeof talkApi>()), getTalk: vi.fn(async () => ({ projects: [] })) }));

const needing =(count: number) => vi.mocked(homeApi.getHome).mockResolvedValue({
  needsYou: { count, lines: Array.from({ length: count }, (_, at) => ({ id: `egress-${at}`, kind: 'egress' as const, behind: { since: 'then', reason: 'why' } })), unread: [] },
  checkedAt: 'now',
});

beforeEach(() => { vi.mocked(homeApi.getHome).mockClear(); needing(0); });

afterEach(() => {
  window.location.hash = '';
  useShellStore.getState().closeMore();
});

const setup = (init: { uses?: boolean; view?: ViewName; hash?: string; moreOpen?: boolean } = {}) => {
  useShellStore.getState().setUser({ id: 'u1', email: 'u@example.com', permissions: { use: init.uses ?? true } });
  if (init.hash) window.location.hash = init.hash;
  useShellStore.setState({ view: init.view ?? 'chat', moreOpen: init.moreOpen ?? false });
  const { unmount } = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PhoneBar /></QueryClientProvider>);
  const bar = screen.getByRole('navigation', { name: 'Main' });
  return {
    bar,
    unmount,
    places: () => within(bar).getAllByRole('button').map((button) => button.textContent),
    moreOpen: () => useShellStore.getState().moreOpen,
    view: () => useShellStore.getState().view,
  };
};

describe('the bar across the bottom of a phone', () => {
  it('offers the first places of the menu, Home first and Projects before Chat, and More', () => {
    expect(setup().places()).toEqual(['Home', 'Projects', 'Chat', 'Apps', 'More']);
  });

  it('offers someone who only works on projects Projects and More, and reads nothing of Home for them', () => {
    expect(setup({ uses: false, view: 'projects' }).places()).toEqual(['Projects', 'More']);
    expect(homeApi.getHome).not.toHaveBeenCalled();
  });

  it('counts on Home what needs the person', async () => {
    needing(3);
    const { bar } = setup();
    expect(await within(bar).findByLabelText('3 need you')).toHaveTextContent('3');
  });

  it('counts on Projects what the person has not read in all of them, for a collaborator too', async () => {
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [{ id: 'p1', name: 'Shop', unread: 2, named: 1, rooms: [] }, { id: 'p2', name: 'Books', unread: 3, named: 0, rooms: [] }] });
    const { bar } = setup({ uses: false, view: 'projects' });
    expect(await within(bar).findByRole('button', { name: 'Projects 5 unread, 1 names you' })).toBeInTheDocument();
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [] });
  });

  it('says which place the person is on', () => {
    const { bar } = setup({ view: 'apps' });
    expect(within(bar).getByRole('button', { name: 'Apps' })).toHaveAttribute('aria-current', 'page');
    for (const other of ['Home', 'Projects', 'Chat', 'More']) expect(within(bar).getByRole('button', { name: other }), other).not.toHaveAttribute('aria-current');
  });

  it('is on Home while the person reads everything that ran, which is beneath it', () => {
    const { bar } = setup({ view: 'activity', hash: '#/activity' });
    expect(within(bar).getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  it.each([
    ['the person is on a tab of Agents, which is listed under it', { view: 'agents', hash: '#/agents/tools' }],
    ['the person is on Machines, which is listed under it', { view: 'machines' }],
    ['its list is open over a place on the bar', { view: 'chat', moreOpen: true }],
  ] as const)('marks More, and no place, when %s', (_when, init) => {
    const { bar } = setup(init);
    expect(within(bar).getByRole('button', { name: 'More' })).toHaveAttribute('aria-current', 'page');
    for (const other of ['Home', 'Projects', 'Chat', 'Apps']) expect(within(bar).getByRole('button', { name: other }), other).not.toHaveAttribute('aria-current');
  });

  it('goes to a place when it is pressed', () => {
    const { bar, view } = setup();
    fireEvent.click(within(bar).getByRole('button', { name: 'Projects' }));
    expect(view()).toBe('projects');
    expect(window.location.hash).toBe('#/projects');
  });

  it('says More opens the list it controls, and whether that list is open', () => {
    const { bar, moreOpen } = setup();
    const more = within(bar).getByRole('button', { name: 'More' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveAttribute('aria-controls', 'more');
    fireEvent.click(more);
    expect(moreOpen()).toBe(true);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(more);
    expect(moreOpen()).toBe(false);
    expect(more).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes More when a place on the bar is chosen', () => {
    const { bar, moreOpen, view } = setup({ view: 'chat', moreOpen: true });
    fireEvent.click(within(bar).getByRole('button', { name: 'Apps' }));
    expect(moreOpen()).toBe(false);
    expect(view()).toBe('apps');
    expect(window.location.hash).toBe('#/apps');
  });

  it('closes More when the bar goes away, so a wider page does not open on it later', () => {
    const { moreOpen, unmount } = setup({ moreOpen: true });
    unmount();
    expect(moreOpen()).toBe(false);
  });
});
