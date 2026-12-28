import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { conversationWorkspacesOf, documentReposOf, type ConversationStates, type RepoDocuments } from './workspace-access.js';

const REPO = { ownerId: 'bo', repo: 'shop' };

describe('what a workspace does to its project\'s repository', () => {
  it('sends, takes and merges the documents, each by the repository\'s own step for it', async () => {
    const repos = mock<RepoDocuments>();
    const sent = { ...REPO, describe: 'A first page', bundle: '/tmp/a.bundle' };
    const taken = { ...REPO, bundle: '/tmp/b.bundle' };
    const merging = { ...REPO, head: 'story', base: 'main', title: 'Story', body: 'Done' };
    repos.pushDocuments.calledWith(sent).mockResolvedValue({ owner: 'bo-git', repo: 'shop', commit: 'c1' });
    repos.pullDocuments.calledWith(taken).mockResolvedValue(true);
    repos.mergeDocuments.calledWith(merging).mockResolvedValue('conflict');
    const documents = documentReposOf(repos);

    expect(await documents.push(sent)).toEqual({ owner: 'bo-git', repo: 'shop', commit: 'c1' });
    expect(await documents.pull(taken)).toBe(true);
    expect(await documents.merge(merging)).toBe('conflict');
  });

  it('sends, takes and removes a branch, and a removal that fails is told to whoever asked', async () => {
    const repos = mock<RepoDocuments>();
    const sent = { ...REPO, describe: 'A drop', bundle: '/tmp/a.bundle', branch: 'drop-1' };
    const taken = { ...REPO, branch: 'drop-1', bundle: '/tmp/b.bundle' };
    repos.pushBranch.calledWith(sent).mockResolvedValue('c2');
    repos.pullBranch.calledWith(taken).mockResolvedValue(true);
    repos.deleteBranch.mockRejectedValue(new Error('Gitea did not answer'));
    const documents = documentReposOf(repos);

    expect(await documents.pushBranch(sent)).toBe('c2');
    expect(await documents.pullBranch(taken)).toBe(true);
    await expect(documents.deleteBranch({ ...REPO, branch: 'drop-1' })).rejects.toThrow('Gitea did not answer');
    expect(repos.deleteBranch).toHaveBeenCalledWith({ ...REPO, branch: 'drop-1' });
  });
});

describe('a conversation\'s workspace, as its page asks for it', () => {
  it('is concluded as that conversation\'s, and says whether it runs', async () => {
    const concluded: unknown[] = [];
    const states = mock<ConversationStates>();
    states.state.calledWith('chat-1').mockResolvedValue('parked');
    const workspaces = conversationWorkspacesOf({ conclude: async (ownerId, place) => { concluded.push({ ownerId, place }); return 'saved'; } }, states);

    expect(await workspaces.conclude('bo', 'chat-1')).toBe('saved');
    expect(concluded).toEqual([{ ownerId: 'bo', place: { kind: 'conversation', id: 'chat-1' } }]);
    expect(await workspaces.state?.('chat-1')).toBe('parked');
  });

  it('has no state to say where this server keeps no conversation workspaces', () => {
    expect(conversationWorkspacesOf({ conclude: async () => undefined }, undefined)).not.toHaveProperty('state');
  });
});
