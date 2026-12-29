import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { healthPage, HOME_PAGE, KOALA_PAGE } from '@koala/engine-core/web-pages';
import App from '../App';
import type { HomeOpens } from '../features/home/api/home';
import { hashOf } from '../features/home/lib/opens';
import type { RunningItem } from '../features/infrastructure/api/running';
import { hashFor } from '../features/infrastructure/lib/opens';
import { router } from './router';
import * as authApi from '../features/platform/api';
import * as clustersApi from '../features/infrastructure/api/clusters';
import * as deploymentsApi from '../features/apps/api/deployments';
import * as credentialsApi from '../features/infrastructure/api/credentials';
import * as groveApi from '../features/projects/api/grove';
import * as identityApi from '../features/instances/api/identity';

vi.mock('../features/platform/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof authApi>, 'getMe', 'logout'));
vi.mock('../features/instances/api/identity', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof identityApi>, { getMyInstance: { instance: null, servesTenants: true } }));
vi.mock('../features/infrastructure/api/clusters', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof clustersApi>, { listClusters: [] }));
vi.mock('../features/apps/api/deployments', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof deploymentsApi>, { listDeployments: [] }));
vi.mock('../features/infrastructure/api/credentials', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof credentialsApi>, { listProviders: [] }));
vi.mock('../features/projects/api/grove', async (importOriginal) => ({
  ...(await importOriginal<typeof groveApi>()),
  listTrees: vi.fn().mockResolvedValue([]),
  listBranches: vi.fn().mockResolvedValue([]),
}));

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  });

const landsOnHome = async (addresses: readonly string[]) => {
  for (const from of addresses) {
    await act(async () => { await router.navigate({ to: from as never }); });
    await waitFor(() => expect(router.state.location.pathname, from).toBe('/home'));
  }
};

describe('TanStack Router configuration and route matching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'test-user', email: 'test@example.com', permissions: { use: true } });
  });

  it('lands the owner on Home, and opens Home from the sidebar', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );

    await act(async () => { await router.navigate({ to: '/' }); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/home'));
    await act(async () => { await router.navigate({ to: '/settings' }); });
    fireEvent.click(await screen.findByRole('button', { name: /^Home/ }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/home');
    });
  });

  it('opens Everything that ran beneath Home, with the way back', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /^Home/ });
    await act(async () => { await router.navigate({ to: '/activity' }); });
    expect(await screen.findByRole('heading', { level: 1, name: 'Everything that ran' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Home/ })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/home'));
  });

  it('opens no page at the addresses Infrastructure and the pages folded into it had, landing on Home instead', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /^Home/ });

    await landsOnHome(['/infrastructure', '/infrastructure/running', '/running', '/temporal', '/monitoring', '/monitoring/cluster/c1', '/monitoring/app/books']);
    await act(async () => { await router.navigate({ to: '/apps/books/modules' as never }); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps/books'));
  });

  it('opens Machines from the sidebar, a page of its own with the ways to add one, to servers\' prices and back', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Machines' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Machines' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/machines');
    for (const [address, heading] of [['/machines/add', 'Add a machine'], ['/machines/rent', 'Rent a server']] as const) {
      await act(async () => { await router.navigate({ to: address }); });
      expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Back to Machines' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/machines'));
    }
  });

  it('keeps a machine\'s page on the tab its address names, and on Overview when it names none Koala knows', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: 'Machines' });
    await act(async () => { await router.navigate({ to: '/machines/$id/$tab', params: { id: 'desk', tab: 'agents' } }); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/machines/desk/agents'));
    await act(async () => { await router.navigate({ to: '/machines/$id/$tab', params: { id: 'desk', tab: 'logs' } }); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/machines/desk'));
  });

  it('opens no page at the addresses Machines replaced, landing on Home instead', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: 'Machines' });
    await landsOnHome(['/mesh', '/host-koala', '/vps-catalog', '/clusters', '/services', '/infrastructure/cluster/c1']);
  });

  it('opens Settings on You, each section at its own address, and You again at a section Koala does not know', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings');
    const sections = () => screen.getByRole('navigation', { name: 'Settings' });
    expect(within(sections()).getByRole('link', { name: 'You' })).toHaveAttribute('aria-current', 'page');
    await act(async () => { await router.navigate({ to: '/settings/$section', params: { section: 'connections' } }); });
    await waitFor(() => expect(within(sections()).getByRole('link', { name: 'Connections' })).toHaveAttribute('aria-current', 'page'));
    expect(router.state.location.pathname).toBe('/settings/connections');
    await act(async () => { await router.navigate({ to: '/settings/$section', params: { section: 'billing' } }); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings'));
    expect(within(sections()).getByRole('link', { name: 'You' })).toHaveAttribute('aria-current', 'page');
  });

  it('opens Models from the sidebar, a page of its own, with running a model on a page that goes back to it, and no longer at the address it had under Studio', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Models' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Models' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/models');
    for (const address of ['/models/run', '/models/run/machine-desk']) {
      await act(async () => { await router.navigate({ to: address as never }); });
      expect(await screen.findByRole('heading', { level: 1, name: 'Run a model' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(address);
      fireEvent.click(screen.getByRole('button', { name: 'Back to Models' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/models'));
    }
    await act(async () => { await router.navigate({ to: '/studio/models' as never }); });
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/studio/models'));
    expect(screen.queryByRole('heading', { level: 1, name: 'Models' })).toBeNull();
  });

  it('opens no page at the address Cloud providers had, landing on Home instead', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: 'Machines' });
    await landsOnHome(['/accounts']);
  });

  it('opens Apps from the sidebar, a page of its own with the way to the catalogue and back', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Apps' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Apps' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/apps');
    await act(async () => { await router.navigate({ to: '/apps/new' }); });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Apps' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps'));
    await act(async () => { await router.navigate({ to: '/apps/$id', params: { id: 'gone' } }); });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Apps' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps'));
  });

  it('has a page of its own, never a redirect, at every address running work, a line of Needs you, mail and pushes link to', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /^Home/ });

    const opens: Record<RunningItem['opens']['kind'], string> = {
      chat: hashFor({ kind: 'chat', id: 'c1' }),
      tree: hashFor({ kind: 'tree', id: 't1' }),
      project: hashFor({ kind: 'project', id: 'p1' }),
      checks: hashFor({ kind: 'checks', id: 'b1' }),
      temporal: hashFor({ kind: 'temporal' }),
    };
    const leads: Record<HomeOpens['kind'], string[]> = {
      chat: [hashOf({ kind: 'chat', id: 'c1' })],
      plan: [hashOf({ kind: 'plan', id: 't1' })],
      story: [hashOf({ kind: 'story', treeId: 't1', branchId: 'b1', leafId: 'l1' })],
      project: [hashOf({ kind: 'project', id: 'p1' }), hashOf({ kind: 'project', id: 'p1', tab: 'releases' })],
      room: [hashOf({ kind: 'room', projectId: 'p1', room: 'general' }), hashOf({ kind: 'room', projectId: 'p1', room: 'story-l1' })],
      app: [hashOf({ kind: 'app', id: 'books' }), hashOf({ kind: 'app', id: 'books', tab: 'people' })],
      machine: [hashOf({ kind: 'machine', id: 'c1', tab: 'details' })],
      settings: [hashOf({ kind: 'settings', section: 'koala' })],
      agents: [hashOf({ kind: 'agents' })],
      activity: [hashOf({ kind: 'activity' })],
    };
    const written = [...new Set([...Object.values(opens), ...Object.values(leads).flat()].map((hash) => hash.replace(/^#/, ''))), HOME_PAGE, KOALA_PAGE, healthPage('app', 'books'), healthPage('cluster', 'c1')];
    const endsAt = async (address: string) => {
      await act(async () => { await router.navigate({ to: address as never }); });
      return router.latestLocation.pathname;
    };
    expect(await endsAt('/evals')).not.toBe('/evals');
    for (const address of written) {
      expect(router.matchRoutes(address, {}).at(-1)?.routeId, address).not.toBe('__root__');
      expect(await endsAt(address), address).toBe(address);
    }
  });

  it('lands on Home from the addresses of root\'s own pages, which a person\'s Koala does not have', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /^Home/ });
    await landsOnHome(['/admin', '/join', '/projects-on']);
  });

  it('opens no page at the archived shared-project addresses, landing on Home instead', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /^Home/ });

    await landsOnHome(['/shared', '/shared/p1', '/hub/join/t1']);
  });

  it('navigates to projects view', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );

    const projectsBtn = await screen.findByRole('button', { name: /^projects/i });
    fireEvent.click(projectsBtn);

    await waitFor(() => {
      expect(screen.getByText(/everything koala is working on/i)).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/projects');
    });
  });

  it('opens Agents from the sidebar under its one heading, moves between its five tabs by address, and has no page at the older addresses', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: /^agents$/i }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/agents');
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Agents' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Runs on its own' })).toBeInTheDocument();

    for (const [tab, address] of [['Tools', '/agents/tools'], ['Procedures', '/agents/procedures'], ['Project types', '/agents/project-types'], ['Extensions', '/agents/extensions'], ['Agents', '/agents']] as const) {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      await waitFor(() => expect(router.state.location.pathname, tab).toBe(address));
      expect(screen.getByRole('tab', { name: tab }), tab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toBeInTheDocument();
    }

    await act(async () => { await router.navigate({ to: '/agents/mcp-servers' }); });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Tools' })).toHaveAttribute('aria-selected', 'true'));

    await landsOnHome(['/memories', '/engine', '/evals', '/tree-types']);
    await landsOnHome(['/studio', '/studio/agents', '/studio/tools/read_file', '/studio/procedures/tool-rounds', '/studio/tree-types', '/studio/extensions', '/studio/models']);

    await router.navigate({ to: '/settings' });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings');
    });
  });

  it('supports deep link navigation to project tree via router.navigate', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );

    await router.navigate({ to: '/projects/$projectId/board/$branchId/$leafId', params: { projectId: 'p-test-123', branchId: 'b1', leafId: 'l1' } });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/projects/p-test-123/board/b1/l1');
      expect(screen.getByRole('button', { name: 'Back to Projects' })).toBeInTheDocument();
    });

    await router.navigate({ to: '/projects/$projectId/talk/$room', params: { projectId: 'p-test-123', room: 'story-l1' } });
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p-test-123/talk/story-l1'));

    await router.navigate({ to: '/projects/$projectId/$tab', params: { projectId: 'p-test-123', tab: 'designs' } });
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p-test-123'));
  });

  it('opens the New project page at its own address from the list\'s one button, and never as a project called new', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await router.navigate({ to: '/projects' });
    fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/new'));
    expect(await screen.findByRole('heading', { name: 'New project' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Project view' })).toBeNull();
  });
});
