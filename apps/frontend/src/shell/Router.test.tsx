import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { healthPage, INFRASTRUCTURE_PAGE } from '@koala/engine-core/web-pages';
import App from '../App';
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

const landsOnChat = async (addresses: readonly string[]) => {
  for (const from of addresses) {
    await act(async () => { await router.navigate({ to: from as never }); });
    await waitFor(() => expect(router.state.location.pathname, from).toBe('/chat'));
  }
};

describe('TanStack Router configuration and route matching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authApi.getMe).mockResolvedValue({ id: 'test-user', email: 'test@example.com', permissions: { use: true } });
  });

  it('opens Infrastructure from the sidebar', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: /infrastructure/i }));

    await waitFor(() => {
      expect(screen.getByTestId('infrastructure-overview')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/infrastructure');
    });
  });

  it('sends the pages folded into Infrastructure to their section', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /infrastructure/i });

    for (const [from, to] of [['/running', '/infrastructure/running'], ['/monitoring', '/infrastructure'], ['/monitoring/cluster/c1', '/machines/c1/details'], ['/monitoring/app/books', '/apps/books'], ['/apps/books/modules', '/apps/books']] as const) {
      await act(async () => { await router.navigate({ to: from as never }); });
      await waitFor(() => expect(router.state.location.pathname, from).toBe(to));
    }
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

  it('opens no page at the addresses Machines replaced, landing on chat instead', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: 'Machines' });
    await landsOnChat(['/mesh', '/host-koala', '/vps-catalog', '/clusters', '/services', '/infrastructure/cluster/c1']);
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

  it('opens no page at the address Cloud providers had, landing on chat instead', async () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: 'Machines' });
    await landsOnChat(['/accounts']);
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

  it('has a page of its own, never a redirect, at every address running work, failures and alerts link to', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /infrastructure/i });

    const opens: Record<RunningItem['opens']['kind'], string> = {
      chat: hashFor({ kind: 'chat', id: 'c1' }),
      tree: hashFor({ kind: 'tree', id: 't1' }),
      project: hashFor({ kind: 'project', id: 'p1' }),
      checks: hashFor({ kind: 'checks', id: 'b1' }),
      temporal: hashFor({ kind: 'temporal' }),
    };
    const written = [...Object.values(opens).map((hash) => hash.replace(/^#/, '')), INFRASTRUCTURE_PAGE, healthPage('app', 'books'), healthPage('cluster', 'c1')];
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

  it('opens no page at the archived shared-project addresses, landing on chat instead', async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: /infrastructure/i });

    await landsOnChat(['/shared', '/shared/p1', '/hub/join/t1']);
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

  it('opens Agents from the sidebar under its one heading, moves between its five tabs by address, and sends the older pages there', async () => {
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

    await router.navigate({ to: '/memories' });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/agents/agent/memory-keeper/memories');
    });
    for (const [from, to] of [['/engine', '/agents'], ['/evals', '/agents'], ['/tree-types', '/agents/project-types']] as const) {
      await act(async () => { await router.navigate({ to: from }); });
      await waitFor(() => expect(router.state.location.pathname, from).toBe(to));
    }
    await landsOnChat(['/studio', '/studio/agents', '/studio/tools/read_file', '/studio/procedures/tool-rounds', '/studio/tree-types', '/studio/extensions', '/studio/models']);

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

    await router.navigate({ to: '/projects/tree/$treeId', params: { treeId: 't-test-123' } });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/projects/tree/t-test-123');
      expect(screen.getByText(/back to projects/i)).toBeInTheDocument();
    });
  });
});
