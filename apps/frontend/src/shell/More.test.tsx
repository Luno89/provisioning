import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useShellStore } from '../features/platform/stores/shell';
import * as platformApi from '../features/platform/api';
import More from './More';

vi.mock('../features/platform/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof platformApi>, 'projectsOnPlace'));

beforeEach(() => {
  vi.mocked(platformApi.projectsOnPlace).mockReset().mockResolvedValue(null);
});

afterEach(() => {
  useShellStore.getState().closeMore();
  window.location.hash = '';
});

const setup = (init: { uses?: boolean } = {}) => {
  useShellStore.getState().setUser({ id: 'u1', email: 'dana@example.com', permissions: { use: init.uses ?? true } });
  useShellStore.setState({ view: 'chat', moreOpen: true });
  const onSignOut = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <More onSignOut={onSignOut} />
    </QueryClientProvider>,
  );
  const more = screen.getByRole('region', { name: 'More' });
  return {
    more,
    onSignOut,
    rows: () => within(within(more).getByRole('list', { name: 'More places' })).getAllByRole('listitem'),
    moreOpen: () => useShellStore.getState().moreOpen,
    view: () => useShellStore.getState().view,
  };
};

describe('More, on a phone', () => {
  it('is the list the bar\'s More button controls, under its own heading', () => {
    const { more } = setup();
    expect(more).toHaveAttribute('id', 'more');
    expect(within(more).getByRole('heading', { level: 1, name: 'More' })).toBeInTheDocument();
  });

  it('lists every place of the menu that is not on the bar, Models and Agents among them, in the menu\'s order, with nothing of Studio', () => {
    const { more, rows } = setup();
    expect(rows().map((row) => within(row).getByRole('button').getAttribute('aria-label'))).toEqual([
      'Open Models', 'Open Machines', 'Open Agents', 'Open Settings',
    ]);
    expect(within(more).queryByText('Studio')).toBeNull();
  });

  it('goes to the place chosen and closes', () => {
    const { more, moreOpen, view } = setup();
    fireEvent.click(within(more).getByRole('button', { name: 'Open Agents' }));
    expect(view()).toBe('agents');
    expect(window.location.hash).toBe('#/agents');
    expect(moreOpen()).toBe(false);
  });

  it('says who is signed in and signs them out', () => {
    const { more, onSignOut } = setup();
    const signedIn = within(more).getByRole('group', { name: 'Signed in' });
    expect(within(signedIn).getByText('dana@example.com')).toBeInTheDocument();
    fireEvent.click(within(signedIn).getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape', () => {
    const { more, moreOpen } = setup();
    fireEvent.keyDown(more, { key: 'Escape' });
    expect(moreOpen()).toBe(false);
  });

  it('leaves every other key alone', () => {
    const { more, moreOpen } = setup();
    fireEvent.keyDown(more, { key: 'a' });
    expect(moreOpen()).toBe(true);
  });

  it('offers someone who only works on projects no places, only who they are and Sign out', () => {
    const { more } = setup({ uses: false });
    expect(within(more).queryByRole('list', { name: 'More places' })).toBeNull();
    expect(within(more).getByText('dana@example.com')).toBeInTheDocument();
    expect(within(more).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('tells someone it is shared with that its owner sees their sign-ins, and tells its owner nothing of the kind', () => {
    const said = 'This Koala\'s owner sees when, and from which device and address, you sign in here. Each sign-in stays visible to them for a year, also after you leave.';
    const { more } = setup({ uses: false });
    expect(within(more).getByText(said)).toBeInTheDocument();
    cleanup();
    expect(within(setup().more).queryByText(said)).toBeNull();
  });

  it('links to root\'s list of the projects its person is on, when this Koala signs in through root', async () => {
    vi.mocked(platformApi.projectsOnPlace).mockResolvedValue('https://app.example.com/#/projects-on');
    const { more } = setup({ uses: false });
    expect((await within(more).findByRole('link', { name: 'Everything shared with you' })).getAttribute('href')).toBe('https://app.example.com/#/projects-on');
  });

  it('offers no such link where there is no root to keep them', async () => {
    const { more } = setup({ uses: false });
    await waitFor(() => expect(platformApi.projectsOnPlace).toHaveBeenCalled());
    expect(within(more).queryByRole('link', { name: 'Everything shared with you' })).toBeNull();
  });

  it('says it could not read where those projects are rather than leaving the link out', async () => {
    vi.mocked(platformApi.projectsOnPlace).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue(null);
    const { more } = setup({ uses: false });
    const notice = await within(more).findByRole('alert');
    expect(notice.textContent).toContain('Koala could not read its place of the projects you are on: Request failed with status code 500');
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(more).queryByRole('alert')).toBeNull());
  });
});
