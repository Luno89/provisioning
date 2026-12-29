import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useShellStore, type ViewName } from '../features/platform/stores/shell';
import PhoneBar from './PhoneBar';

afterEach(() => {
  window.location.hash = '';
  useShellStore.getState().closeMore();
});

const setup = (init: { uses?: boolean; view?: ViewName; hash?: string; moreOpen?: boolean } = {}) => {
  useShellStore.getState().setUser({ id: 'u1', email: 'u@example.com', permissions: { use: init.uses ?? true } });
  if (init.hash) window.location.hash = init.hash;
  useShellStore.setState({ view: init.view ?? 'chat', moreOpen: init.moreOpen ?? false });
  const { unmount } = render(<PhoneBar />);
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
  it('offers the first places of the menu, Projects before Chat, and More', () => {
    expect(setup().places()).toEqual(['Projects', 'Chat', 'Apps', 'More']);
  });

  it('offers someone who only works on projects Projects and More', () => {
    expect(setup({ uses: false, view: 'projects' }).places()).toEqual(['Projects', 'More']);
  });

  it('says which place the person is on', () => {
    const { bar } = setup({ view: 'apps' });
    expect(within(bar).getByRole('button', { name: 'Apps' })).toHaveAttribute('aria-current', 'page');
    for (const other of ['Projects', 'Chat', 'More']) expect(within(bar).getByRole('button', { name: other }), other).not.toHaveAttribute('aria-current');
  });

  it.each([
    ['the person is on a tab of Agents, which is listed under it', { view: 'agents', hash: '#/agents/tools' }],
    ['the person is on Infrastructure, which is listed under it', { view: 'infrastructure' }],
    ['its list is open over a place on the bar', { view: 'chat', moreOpen: true }],
  ] as const)('marks More, and no place, when %s', (_when, init) => {
    const { bar } = setup(init);
    expect(within(bar).getByRole('button', { name: 'More' })).toHaveAttribute('aria-current', 'page');
    for (const other of ['Projects', 'Chat', 'Apps']) expect(within(bar).getByRole('button', { name: other }), other).not.toHaveAttribute('aria-current');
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
