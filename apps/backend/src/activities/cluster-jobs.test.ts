import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { runClusterJob, type NamespacedCluster } from './cluster-jobs.js';

const kubectlSaid = (stderr: string) => Object.assign(new Error(stderr), { name: 'ClusterCommandFailed', result: { code: 1, stdout: '', stderr } });
const refused = 'The connection to the server 127.0.0.1:6443 was refused - did you specify the right host or port?';
const gone = 'Error from server (NotFound): namespaces "app-1" not found';
const job = { name: 'fetch', namespace: 'app-1', manifest: { kind: 'Job', metadata: {} } };

describe('a cluster that cannot be asked while Koala waits on it', () => {
  it('keeps waiting on a Job while its pods cannot be read, and ends once it succeeded', async () => {
    const cluster = mock<NamespacedCluster>();
    cluster.kubectl
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('|')
      .mockRejectedValueOnce(kubectlSaid(refused))
      .mockResolvedValueOnce('1|');
    await runClusterJob(cluster, job, { beat: () => undefined, pollMs: 0 });
    expect(cluster.kubectl).toHaveBeenCalledTimes(4);
  });

  it('ends the Job wait for good, saying why, once the cluster says its namespace is gone', async () => {
    const cluster = mock<NamespacedCluster>();
    cluster.kubectl
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('|')
      .mockRejectedValueOnce(kubectlSaid(gone))
      .mockResolvedValueOnce('1|');
    const ended = runClusterJob(cluster, job, { beat: () => undefined, pollMs: 0 });
    await expect(ended).rejects.toMatchObject({ nonRetryable: true, message: `the job fetch in app-1 cannot be asked: ${gone}` });
  });
});
