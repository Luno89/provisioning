import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MACHINE_CLUSTER_CHANGED } from '@koala/engine-core/machine-join';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from '../App';
import * as clustersApi from '../features/infrastructure/api/clusters';
import * as deploymentsApi from '../features/apps/api/deployments';
import * as authApi from '../features/platform/api';
import * as credentialsApi from '../features/infrastructure/api/credentials';
import * as identityApi from '../features/instances/api/identity';
import * as modelsApi from '../features/models/api';
import { getSocket } from '../features/platform';
import type { Cluster } from '../features/infrastructure/types/cluster';
import { signedInShell } from '../test/signed-in';

vi.mock('../features/instances/api/identity', async (importOriginal) => (await import('../test/mocked-module')).withResolved(importOriginal<typeof identityApi>, { getMyInstance: { instance: null, servesTenants: true } }));
vi.mock('../features/infrastructure/api/clusters', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof clustersApi>, 'listClusters'));
vi.mock('../features/apps/api/deployments', async (importOriginal) => ({
  ...(await (await import('../test/mocked-module')).withMocked(importOriginal<typeof deploymentsApi>, 'listDeployments', 'deployApp')),
  useAppCatalogue: vi.fn(() => ({
    data: [{ id: 'wordpress', deploysFromSpec: false, uiDefaults: { native: { webRepo: 'library/wordpress', webTag: 'apache', dbRepo: 'library/mariadb', dbTag: 'latest' }, hasDatabase: true, strategies: ['native'] } }],
    isLoading: false,
  })),
}));
vi.mock('../features/models/api', async (importOriginal) => ({
  ...(await importOriginal<typeof modelsApi>()),
  useImageTags: vi.fn(() => ({ data: { tags: [], page: 1, pageSize: 30, total: 0, totalPages: 1, sort: 'newest' }, isLoading: false, isFetching: false })),
}));
vi.mock('../features/infrastructure/api/credentials', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof credentialsApi>, 'listProviders'));
vi.mock('../features/platform/api', async (importOriginal) => (await import('../test/mocked-module')).withMocked(importOriginal<typeof authApi>, 'getMe', 'logout'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
});

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    {children}
  </QueryClientProvider>
);

describe('App Dashboard', () => {
  beforeEach(signedInShell);

  it('renders the sidebar with one Infrastructure entry', async () => {
    render(<App />, { wrapper });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Koala' })).toBeInTheDocument();
      expect(screen.queryByText(/no wrinkles/i)).toBeNull();
      expect(screen.getByText('Infrastructure')).toBeInTheDocument();
    });
    expect(screen.queryByText('Clusters')).toBeNull();
    expect(screen.queryByText('Applications')).toBeNull();
  });

  it('opens Infrastructure with its clusters on the page, and Apps with the way to add one', async () => {
    render(<App />, { wrapper });
    fireEvent.click(await screen.findByText('Infrastructure'));
    expect(await screen.findByTestId('infrastructure-overview')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Provision a cluster/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Deploy an app/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }));
    expect(await screen.findByRole('link', { name: 'Add an app' })).toHaveAttribute('href', '#/apps/new');
  });
});

const RACK: Cluster = { id: 'machine-rack', name: 'rack', machineId: 'rack', status: 'healthy' };

const heard = (event: string): void => {
  const socket = getSocket();
  const off = new Set(vi.mocked(socket.off).mock.calls.filter(([name]) => name === event).map(([, listener]) => listener));
  for (const [name, listener] of vi.mocked(socket.on).mock.calls) if (name === event && !off.has(listener)) (listener as () => void)();
};

describe('an app\'s change told by the backend', () => {
  beforeEach(signedInShell);

  it('reads again what the change moves: the apps, their health, what runs, the models and the default model', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const moved = [['deployments'], ['infrastructure', 'overview'], ['running'], ['models'], ['default-model']] as const;
    render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
    await screen.findAllByText('Infrastructure');
    const invalidated = vi.spyOn(client, 'invalidateQueries');
    heard('deployment-updated');
    await waitFor(() => expect(moved.filter((key) => !invalidated.mock.calls.some(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(key)))).toEqual([]));
  });
});

const openWizard = async () => {
  const user = userEvent.setup();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><App /></QueryClientProvider>);
  await user.click(await screen.findByRole('button', { name: 'Apps' }));
  await user.click(await screen.findByRole('link', { name: 'Add an app' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Add an app' })).toBeInTheDocument();
  expect(window.location.hash).toBe('#/apps/new');
  await user.click(screen.getByRole('link', { name: /^WordPress/ }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Set up WordPress' })).toBeInTheDocument();
  expect(window.location.hash).toBe('#/apps/new/wordpress');
  return user;
};

describe('deploying an app while machines come and go', () => {
  beforeEach(signedInShell);

  it('offers a machine that joins while the wizard is open among its targets, the moment the backend says its cluster changed', async () => {
    await openWizard();
    const target = screen.getByLabelText(/target cluster/i);
    expect(within(target).queryByRole('option', { name: /rack/ })).toBeNull();
    vi.mocked(clustersApi.listClusters).mockResolvedValue([RACK]);
    heard(MACHINE_CLUSTER_CHANGED);
    expect(await within(target).findByRole('option', { name: /rack/ })).toBeInTheDocument();
  });

  it('says why a deploy waits, leaves the form and opens the new app\'s page on its logs', async () => {
    vi.mocked(clustersApi.listClusters).mockResolvedValue([RACK]);
    vi.mocked(deploymentsApi.deployApp).mockImplementation(async () => {
      vi.mocked(deploymentsApi.listDeployments).mockResolvedValue([{ id: 'd1', name: 'Wordpress-Production', appType: 'wordpress', clusterId: 'machine-rack', status: 'deploying' }]);
      return { id: 'd1', state: 'waiting', message: 'Wordpress-Production waits for rack to come online' } as never;
    });
    const user = await openWizard();
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'machine-rack');
    expect(screen.getByRole('heading', { level: 1, name: 'Set up WordPress' })).toBeInTheDocument();
    for (let next = screen.queryByRole('button', { name: /^Next/ }); next; next = screen.queryByRole('button', { name: /^Next/ })) await user.click(next);
    await user.click(screen.getByRole('button', { name: /Initiate Deployment/ }));
    expect(await screen.findByText('Wordpress-Production waits for rack to come online')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'Wordpress-Production' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Logs' })).toHaveAttribute('aria-selected', 'true');
    expect(window.location.hash).toBe('#/apps/d1/logs');
    expect(screen.queryByText('No app here')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: /^Set up/ })).toBeNull();
    expect(vi.mocked(deploymentsApi.deployApp).mock.calls[0]?.[0]).toMatchObject({ appType: 'wordpress', clusterId: 'machine-rack' });
  });
});
