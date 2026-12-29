import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NewProject } from './index';
import * as groveApi from '../../api/grove';
import * as projectsApi from '../../api/projects';
import * as peopleApi from '../../api/people';
import * as localAgentsApi from '../../../machines/api';

vi.mock('../../api/grove', async (importOriginal) => ({ ...(await importOriginal<typeof groveApi>()), listTreeTypes: vi.fn(async () => []), createTree: vi.fn() }));
vi.mock('../../api/projects', async (importOriginal) => ({ ...(await importOriginal<typeof projectsApi>()), createProject: vi.fn() }));
vi.mock('../../api/people', async (importOriginal) => ({ ...(await importOriginal<typeof peopleApi>()), inviteToProject: vi.fn(async () => ({})) }));
vi.mock('../../../machines/api', async (importOriginal) => ({ ...(await importOriginal<typeof localAgentsApi>()), listLocalAgentDevices: vi.fn() }));

const machine = (over: Partial<localAgentsApi.LocalAgentDevice> = {}): localAgentsApi.LocalAgentDevice => ({
  id: 'dev-1', name: 'My Laptop', rootDir: '/x', createdAt: '2026-01-01T00:00:00Z', online: true, agents: [], manualAgents: [], agentSignIns: {}, ...over,
});

async function renderExisting(onOpen = vi.fn()): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewProject clusters={[{ id: 'c2', name: 'Rented' }]} onOpen={onOpen} onBack={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('radio', { name: /^A folder or repository you already have/ }));
}

async function withLaptop(): Promise<void> {
  vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([machine()]);
  vi.mocked(projectsApi.createProject).mockResolvedValue({ id: 'p1' });
  await renderExisting();
  await screen.findByRole('option', { name: 'My Laptop' });
}

async function namedDemo(): Promise<void> {
  await withLaptop();
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'demo' } });
  fireEvent.change(screen.getByPlaceholderText('e.g. internal-dashboard'), { target: { value: 'demo' } });
}

const sent = async (): Promise<Record<string, unknown>> => {
  fireEvent.click(screen.getByRole('button', { name: 'Make the project' }));
  await waitFor(() => expect(projectsApi.createProject).toHaveBeenCalled());
  return vi.mocked(projectsApi.createProject).mock.calls[0]![0] as Record<string, unknown>;
};

describe('a project from a folder or repository already there', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('offers the person\'s machines as where its work runs, beside the sandboxed default, and marks one that is offline', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([machine(), machine({ id: 'dev-2', name: 'Old Desktop', online: false })]);
    await renderExisting();
    expect(await screen.findByRole('option', { name: 'My Laptop' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Old Desktop (offline)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Sandboxed cluster (default)' })).toBeInTheDocument();
  });

  it('registers a repository with the cluster it deploys to, and opens the project made', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([]);
    vi.mocked(projectsApi.createProject).mockResolvedValue({ id: 'p1' });
    const onOpen = vi.fn();
    await renderExisting(onOpen);
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'demo' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. internal-dashboard'), { target: { value: 'demo-repo' } });
    fireEvent.change(screen.getByLabelText('Target cluster'), { target: { value: 'c2' } });
    expect(await sent()).toEqual({ name: 'demo', executionApproval: 'plan', giteaRepo: 'demo-repo', createRepo: true, targetClusterId: 'c2', autoDeployOnBuild: true });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p1'));
  });

  it('sends the machine chosen and asks for approval of each command unless the box is cleared', async () => {
    await namedDemo();
    fireEvent.change(screen.getByDisplayValue('Sandboxed cluster (default)'), { target: { value: 'dev-1' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /require my approval/i }));
    expect(await sent()).toMatchObject({ executionTargetDeviceId: 'dev-1', executionApproval: 'auto' });
  });

  it('asks for approval by default', async () => {
    await namedDemo();
    expect(await sent()).toMatchObject({ executionApproval: 'plan' });
  });

  it('asks for a folder in place of a repository once a machine is chosen, and sends no repository', async () => {
    await withLaptop();
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'second-thing' } });
    fireEvent.change(screen.getByDisplayValue('Sandboxed cluster (default)'), { target: { value: 'dev-1' } });
    expect(screen.queryByText(/gitea repository name/i)).not.toBeInTheDocument();
    expect(screen.getByText(/subfolder on that machine/i)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/leave blank for the machine's root/i), { target: { value: 'apps/two' } });
    expect(await sent()).toEqual({ name: 'second-thing', executionApproval: 'plan', executionTargetDeviceId: 'dev-1', executionTargetPath: 'apps/two' });
  });

  it('says so when no machines are registered', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([]);
    await renderExisting();
    expect(await screen.findByText(/no machines registered yet/i)).toBeInTheDocument();
  });

  it('says the Koala could not read the machines instead of saying none are registered, and offers them once it answers again', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue([machine()]);
    await renderExisting();
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Koala could not read its machines: Request failed with status code 500');
    expect(screen.queryByText(/no machines registered yet/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('option', { name: 'My Laptop' })).toBeInTheDocument();
  });

  it('invites the people named to the project made', async () => {
    await namedDemo();
    fireEvent.change(screen.getByLabelText('People to invite'), { target: { value: 'bo@example.com' } });
    await sent();
    await waitFor(() => expect(peopleApi.inviteToProject).toHaveBeenCalledWith('p1', 'bo@example.com'));
  });

  it('says why the project was not made', async () => {
    vi.mocked(localAgentsApi.listLocalAgentDevices).mockResolvedValue([]);
    vi.mocked(projectsApi.createProject).mockRejectedValue(new Error('That machine (at that path) is already the execution target for another project.'));
    await renderExisting();
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'demo' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. internal-dashboard'), { target: { value: 'demo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That machine (at that path) is already the execution target for another project.');
  });
});
