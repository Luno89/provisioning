import { describe, expect, it } from 'vitest';
import { COLLABORATOR_ROLE, type Principal } from '../../platform/lib/permissions.js';
import type { Branch, Leaf } from './leaves.js';
import type { Tree } from './trees.js';
import { groveSeenBy } from './grove-view.js';

const tree = (id: string, projectIds: string[]): Tree => ({ id, ownerId: 'ann', name: id, type: 'odoo', projectIds, createdAt: 't', updatedAt: 't' } as Tree);
const branch = (id: string, treeId: string): Branch => ({ id, ownerId: 'ann', treeId, title: id, createdAt: 't', updatedAt: 't' });
const leaf = (id: string, branchId: string): Leaf => ({ id, ownerId: 'ann', branchId, title: id } as Leaf);

const grove = {
  projects: [{ id: 'p1', ownerId: 'ann', roles: [COLLABORATOR_ROLE] }, { id: 'p2', ownerId: 'ann', roles: [COLLABORATOR_ROLE] }],
  trees: [tree('shop', ['p1']), tree('blog', ['p2'])],
  branches: [branch('checkout', 'shop'), branch('posts', 'blog')],
  leaves: [leaf('pay', 'checkout'), leaf('write', 'posts')],
};

const ann: Principal = { kind: 'person', id: 'ann', claims: [{ role: 'person' }, { role: 'instance-owner' }] };
const bo: Principal = { kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] };
const cy: Principal = { kind: 'person', id: 'cy', claims: [{ role: 'person' }] };

const ids = (seen: ReturnType<typeof groveSeenBy>) => ({ trees: seen.trees.map((t) => t.id), branches: seen.branches.map((b) => b.id), leaves: seen.leaves.map((l) => l.id) });

describe('which of an owner\'s trees a person sees', () => {
  it('shows the owner all of theirs', () => {
    expect(ids(groveSeenBy(ann, grove))).toEqual({ trees: ['shop', 'blog'], branches: ['checkout', 'posts'], leaves: ['pay', 'write'] });
  });

  it('shows someone on a project only the trees of that project, with their branches and leaves', () => {
    expect(ids(groveSeenBy(bo, grove))).toEqual({ trees: ['shop'], branches: ['checkout'], leaves: ['pay'] });
  });

  it('shows someone on no project nothing', () => {
    expect(ids(groveSeenBy(cy, grove))).toEqual({ trees: [], branches: [], leaves: [] });
  });

  it('shows someone on a project no tree of a project this Koala no longer has, whatever their claim says', () => {
    expect(ids(groveSeenBy(bo, { ...grove, projects: grove.projects.filter((project) => project.id !== 'p1') }))).toEqual({ trees: [], branches: [], leaves: [] });
  });
});
