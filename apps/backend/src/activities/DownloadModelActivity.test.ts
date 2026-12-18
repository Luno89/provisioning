import { ApplicationFailure } from '@temporalio/common';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { modelJobName, STALLED_REPORTS, type ClusterAccess, type Reach } from '../infrastructure/index.js';
import type { ModelStartup } from '../platform/index.js';
import { DownloadModelActivity } from './DownloadModelActivity.js';
import type { StartupTold } from './startup-told.js';

const DESK: Reach = { clusterId: 'machine-desk', kind: 'koala' } as Reach;
const nobody: StartupTold = { tell: async () => undefined };
let access: ReturnType<typeof mock<ClusterAccess>>;
let applied: Record<string, unknown>[];
let said: (readonly string[])[];

beforeEach(() => {
  access = mock<ClusterAccess>();
  applied = [];
  said = [];
  access.follow.mockImplementation(async () => ({ pid: 1, stop: () => undefined, exited: new Promise(() => undefined), ended: new Promise(() => undefined) }));
  access.apply.mockImplementation(async (_target, manifest) => { applied.push(JSON.parse(manifest) as Record<string, unknown>); return ''; });
  access.kubectl.mockImplementation(async (_target, args) => {
    said.push(args);
    if (args.includes('jsonpath={.status.succeeded}|{.status.failed}')) return '1|';
    if (args.includes('logs')) return '2 files, 0.0 GB\ncomplete';
    return '';
  });
});

const args = { clusterId: 'machine-desk', reach: DESK, image: 'vllm/vllm-openai:v0.7.2', modelRepo: 'acme/tiny', cacheHostPath: '/var/lib/rancher/vllm-model-cache' };

describe('downloading a model on the machine that runs it', () => {
  it('makes Koala\'s models namespace and runs the job there, on the cluster it was handed', async () => {
    expect(await DownloadModelActivity(args, { access, startups: nobody })).toEqual({ skipped: false, modelDir: '/var/lib/rancher/vllm-model-cache/acme-tiny' });
    expect(applied.map((manifest) => manifest.kind)).toEqual(['Namespace', 'Job']);
    expect(access.apply.mock.calls.every(([target]) => target === DESK)).toBe(true);
    expect(JSON.stringify(applied[1])).toContain('"image":"vllm/vllm-openai:v0.7.2"');
  });

  it('fetches one file of a repository into a folder of that file\'s own, so two files of one repository never share one', async () => {
    const one = await DownloadModelActivity({ ...args, file: 'tiny-iq8r.rad' }, { access, startups: nobody });
    expect(one).toEqual({ skipped: false, modelDir: '/var/lib/rancher/vllm-model-cache/acme-tiny-tiny-iq8r-rad' });
    const job = applied[1] as { spec: { template: { spec: { containers: Array<{ env: Array<{ name: string; value?: string }> }> } } } };
    expect(job.spec.template.spec.containers[0]?.env).toEqual(expect.arrayContaining([{ name: 'FILE', value: 'tiny-iq8r.rad' }, { name: 'FOLDER', value: 'acme-tiny-tiny-iq8r-rad' }]));
    expect((await DownloadModelActivity({ ...args, file: 'tiny-fp8.rad' }, { access, startups: nobody })).modelDir).toBe('/var/lib/rancher/vllm-model-cache/acme-tiny-tiny-fp8-rad');
  });

  it('hands cacheOwner to the download job so the cache and model files belong to the machine user', async () => {
    await DownloadModelActivity({ ...args, cacheOwner: { uid: 1000, gid: 1001 } }, { access, startups: nobody });
    const job = applied[1] as { spec: { template: { spec: { containers: Array<{ env: Array<{ name: string; value?: string }> }> } } } };
    expect(job.spec.template.spec.containers[0]?.env).toEqual(expect.arrayContaining([
      { name: 'CACHE_UID', value: '1000' },
      { name: 'CACHE_GID', value: '1001' },
    ]));
  });

  it('hands a token through a Secret the job reads, removed once the job ends', async () => {
    await DownloadModelActivity({ ...args, hfToken: 'hf_gated' }, { access, startups: nobody });
    expect(applied.map((manifest) => manifest.kind)).toEqual(['Namespace', 'Secret', 'Job']);
    expect(JSON.stringify(applied[2])).not.toContain('hf_gated');
    expect(said.some((call) => call.includes('delete') && call.includes('secret'))).toBe(true);
  });

  it('says the model was already on the machine when the job found it there', async () => {
    access.kubectl.mockImplementation(async (_target, argv) => (argv.includes('logs') ? 'already on this machine' : argv.includes('jsonpath={.status.succeeded}|{.status.failed}') ? '1|' : ''));
    expect(await DownloadModelActivity(args, { access, startups: nobody })).toMatchObject({ skipped: true });
  });

  const failedSaying = (logs: string) => access.kubectl.mockImplementation(async (_target, argv) => (argv.includes('logs') ? logs : argv.includes('jsonpath={.status.succeeded}|{.status.failed}') ? '|1' : ''));
  const failure = async (): Promise<ApplicationFailure> => DownloadModelActivity(args, { access, startups: nobody }).then(() => { throw new Error('the download succeeded'); }, (err: unknown) => err as ApplicationFailure);
  const TREE = 'https://huggingface.co/api/models/acme/tiny/tree/main?recursive=true';

  it('asks again when Hugging Face refused the connection or its name could not be looked up just now, saying why', async () => {
    failedSaying(`koala-reach-failed {"url": "${TREE}", "said": "[Errno 111] Connection refused", "code": "ECONNREFUSED"}`);
    const refused = await failure();
    expect(refused).toBeInstanceOf(ApplicationFailure);
    expect(refused.nonRetryable).toBe(false);
    expect(refused.message).toBe(`acme/tiny could not be downloaded from ${TREE} just now: it refused the connection (ECONNREFUSED); it is asked again`);
    failedSaying(`koala-reach-failed {"url": "${TREE}", "said": "[Errno -3] Temporary failure in name resolution", "code": "EAI_AGAIN"}`);
    expect((await failure()).nonRetryable).toBe(false);
  });

  it('fails for good on a 404 or a refused token, saying what to check', async () => {
    failedSaying(`fetched config.json\nkoala-reach-failed {"url": "${TREE}", "status": 404, "said": "404 Not Found"}`);
    const gone = await failure();
    expect(gone.nonRetryable).toBe(true);
    expect(gone.message).toBe(`Hugging Face answered 404 for ${TREE}: it says what was asked for is gone (404); check the model name and its revision`);
    failedSaying(`koala-reach-failed {"url": "${TREE}", "status": 401, "said": "401 Unauthorized"}`);
    const refused = await failure();
    expect(refused.nonRetryable).toBe(true);
    expect(refused.message).toBe(`Hugging Face answered 401 for ${TREE}: it refused the request (401); check the model's name or your token: Hugging Face answers 401 for a model it does not have as well as for a token it refuses`);
  });

  it('fails for good with the job\'s own words when it failed without asking Hugging Face anything', async () => {
    failedSaying('no files found for acme/tiny@main: check the model name and revision');
    const said = await failure();
    expect(said.nonRetryable).toBe(true);
    expect(said.message).toContain('no files found for acme/tiny@main');
  });

  it('asks again when the failed job\'s log could not be read just now, rather than failing for good', async () => {
    access.kubectl.mockImplementation(async (_target, argv) => {
      if (argv.includes('logs')) throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:6443'), { code: 'ECONNREFUSED' });
      return argv.includes('jsonpath={.status.succeeded}|{.status.failed}') ? '|1' : '';
    });
    const unread = await failure();
    expect(unread.nonRetryable).toBe(false);
    expect(unread.message).toBe('the log of the job that downloads acme/tiny could not be read just now: it refused the connection (ECONNREFUSED); it is asked again');
  });

  describe('telling the person how far it is', () => {
    const report = (done: number, t: number, file = 'model.safetensors') => `koala-download-progress ${JSON.stringify({ done, total: 19_000_000_000, file, t })}\n`;
    let told: ModelStartup[];
    const startups: StartupTold = { tell: async (id, startup) => { if (id === 'record-1') told.push(startup); } };

    const runningWhileSaying = (chunks: readonly string[]) => {
      let finished = false;
      access.kubectl.mockImplementation(async (_target, argv) => {
        if (argv.includes('jsonpath={.status.succeeded}|{.status.failed}')) return finished ? '1|' : '|';
        if (argv.includes('logs')) return 'complete';
        return '';
      });
      access.follow.mockImplementation(async (_target, argv, heard) => {
        expect(argv).toEqual(expect.arrayContaining(['logs', '-f', `job/${modelJobName('acme-tiny')}`]));
        for (const chunk of chunks) heard(chunk);
        finished = true;
        return { pid: 1, stop: () => undefined, exited: new Promise(() => undefined), ended: new Promise(() => undefined) };
      });
    };

    beforeEach(() => { told = []; });

    it('shows the bytes it has of the total, its rate and the file, as the job reports them', async () => {
      runningWhileSaying([report(1_000_000_000, 10), report(1_200_000_000, 11).slice(0, 20), report(1_200_000_000, 11).slice(20)]);
      await DownloadModelActivity({ ...args, deploymentRecordId: 'record-1' }, { access, startups }, undefined, { pollMs: 0 });
      expect(told.at(-1)).toEqual({ phase: 'downloading', download: { done: 1_200_000_000, total: 19_000_000_000, file: 'model.safetensors', bytesPerSecond: 200_000_000, stalled: false } });
    });

    it('shows a download whose bytes stopped moving as stalled, and moving again once they do', async () => {
      const still = Array.from({ length: STALLED_REPORTS + 1 }, (_, at) => report(2_000_000_000, 20 + at));
      runningWhileSaying([report(1_000_000_000, 19), ...still]);
      await DownloadModelActivity({ ...args, deploymentRecordId: 'record-1' }, { access, startups }, undefined, { pollMs: 0 });
      expect(told.at(-1)?.download).toMatchObject({ done: 2_000_000_000, stalled: true });
      told = [];
      runningWhileSaying([report(1_000_000_000, 19), ...still, report(2_050_000_000, 21 + STALLED_REPORTS)]);
      await DownloadModelActivity({ ...args, deploymentRecordId: 'record-1' }, { access, startups }, undefined, { pollMs: 0 });
      expect(told.at(-1)?.download).toMatchObject({ done: 2_050_000_000, stalled: false });
    });
  });

  it('says the machine\'s disk is read-only, with the path, for good', async () => {
    failedSaying('koala-reach-failed {"url": "https://huggingface.co/acme/tiny/resolve/main/config.json", "disk": "/cache/acme-tiny", "said": "[Errno 30] Read-only file system", "code": "EROFS"}');
    const readOnly = await failure();
    expect(readOnly.nonRetryable).toBe(true);
    expect(readOnly.message).toBe('acme/tiny could not be written on the machine: its disk is read-only at /cache/acme-tiny');
  });
});
