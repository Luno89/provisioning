import { describe, expect, it } from 'vitest';
import { failureOf } from '@koala/engine-core/failures';
import { pushOpenWebUiWebSearchConfig } from './openwebui-admin.js';

const CONFIG = 'http://localhost:8080/api/v1/retrieval/config';
const SELECTOR = { spec: { selector: { matchLabels: { app: 'open-webui-a1' } } } };

const pod = (name: string, extra: { ready?: boolean; leaving?: boolean; born?: string } = {}) => ({
  metadata: { name, creationTimestamp: extra.born ?? '2026-12-09T10:00:00Z', ...(extra.leaving ? { deletionTimestamp: '2026-12-09T10:05:00Z' } : {}) },
  status: { conditions: [{ type: 'Ready', status: extra.ready === false ? 'False' : 'True' }] },
});

const OLD_AND_NEW = [pod('open-webui-old', { leaving: true, born: '2026-12-09T09:00:00Z' }), pod('open-webui-new', { born: '2026-12-09T10:00:00Z' })];

const pushed = (exec: () => Promise<string>, pods: unknown[] = OLD_AND_NEW) => {
  const ran: string[][] = [];
  const kubectl = async (args: string[]) => {
    ran.push(args);
    if (args[0] === 'get' && args[1] === 'deployment') return JSON.stringify(SELECTOR);
    if (args[0] === 'get' && args[1] === 'pods') return JSON.stringify({ items: pods });
    return exec();
  };
  return { ran, push: () => pushOpenWebUiWebSearchConfig(kubectl, 'webui-1a2b', { enableWebSearch: true }) };
};

const failed = (push: () => Promise<void>) => push().then(() => undefined, (err: unknown) => err);

describe('pushing web search settings into a running Open WebUI', () => {
  it('asks the Ready pod that is not shutting down, with a limit on connecting and none on its answer', async () => {
    const { ran, push } = pushed(async () => 'OK: pushed web search config via Open WebUI admin API');
    await push();
    expect(ran[1]).toEqual(['get', 'pods', '-n', 'webui-1a2b', '-l', 'app=open-webui-a1', '-o', 'json']);
    const exec = ran.at(-1)!;
    expect(exec.slice(0, 8)).toEqual(['exec', '-n', 'webui-1a2b', 'open-webui-new', '-c', 'open-webui', '--', 'python3']);
    expect(exec.at(-1)).toContain('opener.open(');
    expect(exec.at(-1)).not.toMatch(/urlopen|timeout=/);
  });

  it('asks the newest of several Ready pods, so settings land in the one a rollout just brought up', async () => {
    const { ran, push } = pushed(async () => 'OK: pushed web search config via Open WebUI admin API', [pod('open-webui-older', { born: '2026-12-09T08:00:00Z' }), pod('open-webui-newest', { born: '2026-12-09T11:00:00Z' }), pod('open-webui-middle', { born: '2026-12-09T09:30:00Z' })]);
    await push();
    expect(ran.at(-1)![3]).toBe('open-webui-newest');
  });

  it('waits, as temporary, while Open WebUI has no Ready pod that is not shutting down', async () => {
    const { ran, push } = pushed(async () => 'OK', [pod('open-webui-old', { leaving: true }), pod('open-webui-new', { ready: false })]);
    expect(failureOf(await failed(push))).toEqual({ kind: 'temporary', reason: 'Open WebUI in webui-1a2b has no Ready pod that is not shutting down yet' });
    expect(ran.some((args) => args[0] === 'exec')).toBe(false);
  });

  it('asks again when the pod it asked went away under it', async () => {
    for (const said of ['error: unable to upgrade connection: container not found ("open-webui")', 'Error from server (NotFound): pods "open-webui-new" not found', 'command terminated with exit code 137']) {
      const gone = await failed(pushed(async () => { throw Object.assign(new Error(said), { name: 'ClusterCommandFailed' }); }).push);
      expect(failureOf(gone).kind).toBe('temporary');
      expect((gone as Error).message).toContain('open-webui-new');
    }
  });

  it('fails so it is asked again when Open WebUI refused the connection, saying why', async () => {
    const refused = await failed(pushed(async () => `koala-reach-failed {"url": "${CONFIG}", "said": "[Errno 111] Connection refused", "code": "ECONNREFUSED"}`).push);
    expect((refused as Error).message).toBe(`Open WebUI's web search settings could not be pushed to ${CONFIG}: [Errno 111] Connection refused`);
    expect(failureOf(refused)).toEqual({ kind: 'temporary', reason: 'it refused the connection (ECONNREFUSED)' });
  });

  it('asks again while Open WebUI\'s database is locked', async () => {
    const locked = await failed(pushed(async () => 'koala-reach-failed {"url": "sqlite:///app/backend/data/webui.db", "said": "database is locked", "code": "SQLITE_BUSY"}').push);
    expect(failureOf(locked)).toEqual({ kind: 'temporary', reason: 'it is busy (SQLITE_BUSY)' });
  });

  it('fails for good when Open WebUI refused the request', async () => {
    expect(failureOf(await failed(pushed(async () => `koala-reach-failed {"url": "${CONFIG}", "status": 401, "said": "401 Unauthorized"}`).push))).toEqual({ kind: 'final', reason: 'it refused the request (401)' });
  });
});
