import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TreeTypes } from './index.js';
import * as groveApi from '../../api/grove.js';
import type { TreeType } from '../../types/grove.js';

const params = vi.hoisted(() => ({ typeId: undefined as string | undefined, part: undefined as string | undefined }));
const went = vi.hoisted(() => vi.fn());
const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));

vi.mock('@tanstack/react-router', async () => (await import('../../../../test/explorer-router.js')).explorerRouter(params, went));

vi.mock('./TreeTypeEditor.js', () => ({ TreeTypeEditor: (props: Record<string, unknown>) => { seen.props = props; return <div data-testid="editor" />; } }));

vi.mock('../../api/grove.js', async (orig) => ({ ...(await orig<typeof groveApi>()), listTreeTypes: vi.fn() }));

const treeType = (over: Partial<TreeType>): TreeType => ({ id: 'mcp-server', label: 'MCP server', summary: '', language: 'node', produces: 'service', doneMeans: '', files: [], ...over });

const show = () => {
  vi.mocked(groveApi.listTreeTypes).mockResolvedValue([treeType({}), treeType({ id: 'research-paper', label: 'Research paper', produces: 'artefact' })]);
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TreeTypes /></QueryClientProvider>);
};

const tree = () => within(screen.getByRole('complementary', { name: 'Project types' }));

beforeEach(() => {
  seen.props = {};
  params.typeId = undefined;
  params.part = undefined;
});

describe('the tree types explorer when the Koala cannot read them', () => {
  it('says so with a way to try again, rather than that the type opened does not exist', async () => {
    params.typeId = 'mcp-server';
    vi.mocked(groveApi.listTreeTypes).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue([treeType({})]);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TreeTypes /></QueryClientProvider>);
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Koala could not read its project types: Request failed with status code 500');
    expect(screen.queryByText(/There is no project type called/)).toBeNull();
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('editor')).toBeInTheDocument();
  });
});

describe('the tree types explorer', () => {
  it('groups tree types by what they make', async () => {
    show();
    expect(await tree().findByText('Build something that runs')).toBeInTheDocument();
    expect(tree().getByText('Produce a document or artefact')).toBeInTheDocument();
    expect(tree().getByText('Research paper').closest('a')).toHaveAttribute('href', '/agents/project-types/research-paper');
  });

  it('opens a type on its overview, and each part on its own', async () => {
    params.typeId = 'mcp-server';
    show();
    expect(await screen.findByTestId('editor')).toBeInTheDocument();
    expect(seen.props).toMatchObject({ type: { id: 'mcp-server' }, only: 'overview' });
  });

  it('opens one part of it', async () => {
    params.typeId = 'mcp-server';
    params.part = 'scaffold';
    show();
    await screen.findByTestId('editor');
    expect(seen.props).toMatchObject({ only: 'scaffold' });
    expect(screen.getByRole('navigation', { name: 'Path' })).toHaveTextContent('Project typesMCP serverScaffold');
  });

  it('starts a new project type from a name', async () => {
    show();
    await tree().findByText('MCP server');
    await userEvent.click(screen.getByRole('button', { name: 'New project type' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Name of the new project type' }), 'Game Server{Enter}');
    expect(seen.props).toMatchObject({ type: undefined, initialLabel: 'Game Server' });
    act(() => { (seen.props.onSaved as (saved: TreeType) => void)(treeType({ id: 'game-server' })); });
    expect(went).toHaveBeenCalledWith({ to: '/agents/project-types/$typeId', params: { typeId: 'game-server' } });
    expect(screen.queryByTestId('editor')).toBeNull();
  });
});
