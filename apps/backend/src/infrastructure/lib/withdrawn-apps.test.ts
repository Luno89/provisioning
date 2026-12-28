import { describe, expect, it } from 'vitest';
import { withdrawnAppRefusal } from './withdrawn-apps.js';
import { bindingsToWithdrawnApps } from './binding-resolve.js';

describe('an app type Koala no longer deploys', () => {
  it('refuses MinIO, saying what happens to one already running, and nothing else', () => {
    expect(withdrawnAppRefusal('minio')).toBe('MinIO is no longer an app Koala deploys: a MinIO app you already run can still be removed, and Koala keeps your files in its own store');
    expect(withdrawnAppRefusal('nextcloud')).toBeUndefined();
    expect(withdrawnAppRefusal(undefined)).toBeUndefined();
  });
});

describe('the person\'s projects bound to a MinIO app', () => {
  const deployments = [
    { id: 'd1', name: 'files', appType: 'minio', ownerId: 'ann', status: 'running' },
    { id: 'd2', name: 'db', appType: 'mariadb', ownerId: 'ann', status: 'running' },
    { id: 'd3', name: 'files', appType: 'minio', ownerId: 'bob', status: 'running' },
  ];
  const projects = [
    { id: 'p1', name: 'Shop', ownerId: 'ann', needs: [{ service: 'files', as: 's3' }, { service: 'db' }] },
    { id: 'p2', name: 'Blog', ownerId: 'ann', needs: [{ service: 'db' }, { service: 'koala-store' }] },
    { id: 'p3', name: 'Notes', ownerId: 'ann' },
    { id: 'p4', name: 'Theirs', ownerId: 'bob', needs: [{ service: 'files' }] },
  ];

  it('names each of the person\'s projects that binds one of their MinIO apps, and what to do', () => {
    expect(bindingsToWithdrawnApps(projects, deployments, 'ann')).toEqual([{
      projectId: 'p1',
      projectName: 'Shop',
      appId: 'd1',
      appName: 'files',
      reason: 'Shop is bound to files, a MinIO app Koala no longer deploys: bind koala-store, Koala\'s own store, in its place, or its next deploy is refused',
    }]);
  });

  it('says nothing to someone whose projects bind no MinIO app', () => {
    expect(bindingsToWithdrawnApps(projects, deployments.filter((deployment) => deployment.ownerId !== 'ann'), 'ann')).toEqual([]);
    expect(bindingsToWithdrawnApps(projects, deployments, 'carol')).toEqual([]);
  });
});
