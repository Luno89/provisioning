import { describe, expect, it } from 'vitest';
import type { Principal } from '../../platform/lib/permissions.js';
import type { ProjectMetadata } from '../../platform/lib/types.js';
import { reachOf } from './project-reach.js';

const shop = { id: 'p1', name: 'Shop', ownerId: 'ann', createdAt: 't' } as ProjectMetadata;
const owner: Principal = { kind: 'person', id: 'ann', claims: [{ role: 'person' }, { role: 'instance-owner' }] };
const onShop: Principal = { kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] };
const onAnother: Principal = { kind: 'person', id: 'cy', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p2' }] };

describe('how a person reaches a project on this Koala', () => {
  it('gives its owner every action', () => {
    for (const action of ['see', 'change', 'build'] as const) expect(reachOf(shop, owner, action)).toEqual({ ok: true, project: shop });
  });

  it('lets someone on the project see it, and says only its owner may do more', () => {
    expect(reachOf(shop, onShop, 'see')).toEqual({ ok: true, project: shop });
    expect(reachOf(shop, onShop, 'change')).toEqual({ ok: false, status: 403, error: 'Only the owner can change this project.' });
    expect(reachOf(shop, onShop, 'build')).toEqual({ ok: false, status: 403, error: 'Only the owner can build this project.' });
  });

  it('hides it from anyone not on it, whatever they ask, and a project that is not there', () => {
    for (const action of ['see', 'change'] as const) expect(reachOf(shop, onAnother, action)).toEqual({ ok: false, status: 404, error: 'Project not found' });
    expect(reachOf(undefined, owner, 'see')).toEqual({ ok: false, status: 404, error: 'Project not found' });
  });

  it('hides a project nobody owns even from someone on it, so nobody acts for a missing owner', () => {
    const { ownerId: _owner, ...ownerless } = shop;
    expect(reachOf(ownerless, onShop, 'see')).toEqual({ ok: false, status: 404, error: 'Project not found' });
  });
});
