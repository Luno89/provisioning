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
vi.mock('../../../machines/api', async (importOriginal) => ({ ...(await importOriginal<typeof localAgentsApi>()), listLocalAgentDevices: vi.fn(async () => []) }));

async function renderExisting(onOpen = vi.fn()): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewProject clusters={[{ id: 'c2', name: 'Rented' }]} onOpen={onOpen} onBack={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('radio', { name: /repository you already have/ }));
}

async function namedDemo(onOpen = vi.fn()): Promise<void> {
  await renderExisting(onOpen);
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'demo' } });
  fireEvent.change(screen.getByPlaceholderText('e.g. internal-dashboard'), { target: { value: 'demo-repo' } });
}

const sent = async (): Promise<Record<string, unknown>> => {
  fireEvent.click(screen.getByRole('button', { name: 'Make the project' }));
  await waitFor(() => expect(projectsApi.createProject).toHaveBeenCalled());
  return vi.mocked(projectsApi.createProject).mock.calls[0]![0] as Record<string, unknown>;
};

describe('a project from a repository already there', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(projectsApi.createProject).mockResolvedValue({ id: 'p1' });
  });

  it('asks neither where its work runs nor for approval of each command, which Koala would not keep to, and reads no machines', async () => {
    await renderExisting();
    expect(screen.queryByText(/work runs|Subfolder|runs directly out of/)).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /approval/i })).toBeNull();
    expect(localAgentsApi.listLocalAgentDevices).not.toHaveBeenCalled();
  });

  it('registers a repository with the cluster it deploys to, and opens the project made', async () => {
    const onOpen = vi.fn();
    await namedDemo(onOpen);
    fireEvent.change(screen.getByLabelText('Target cluster'), { target: { value: 'c2' } });
    expect(await sent()).toEqual({ name: 'demo', giteaRepo: 'demo-repo', createRepo: true, targetClusterId: 'c2', autoDeployOnBuild: true });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p1'));
  });

  it('invites the people named to the project made', async () => {
    await namedDemo();
    fireEvent.change(screen.getByLabelText('People to invite'), { target: { value: 'bo@example.com' } });
    await sent();
    await waitFor(() => expect(peopleApi.inviteToProject).toHaveBeenCalledWith('p1', 'bo@example.com'));
  });

  it('says why the project was not made', async () => {
    vi.mocked(projectsApi.createProject).mockRejectedValue(new Error('Deploy to one of your own clusters.'));
    await namedDemo();
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Deploy to one of your own clusters.');
  });
});
