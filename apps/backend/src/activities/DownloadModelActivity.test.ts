import { ApplicationFailure } from '@temporalio/common';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ClusterAccess, Reach } from '../infrastructure/index.js';
import { DownloadModelActivity } from './DownloadModelActivity.js';

const DESK: Reach = { clusterId: 'machine-desk', kind: 'koala' } as Reach;
let access: ReturnType<typeof mock<ClusterAccess>>;
let applied: Record<string, unknown>[];
let said: (readonly string[])[];

beforeEach(() => {
  access = mock<ClusterAccess>();
  applied = [];
  said = [];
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
    expect(await DownloadModelActivity(args, { access })).toEqual({ skipped: false, modelDir: '/var/lib/rancher/vllm-model-cache/acme-tiny' });
    expect(applied.map((manifest) => manifest.kind)).toEqual(['Namespace', 'Job']);
    expect(access.apply.mock.calls.every(([target]) => target === DESK)).toBe(true);
    expect(JSON.stringify(applied[1])).toContain('"image":"vllm/vllm-openai:v0.7.2"');
  });

  it('hands a token through a Secret the job reads, removed once the job ends', async () => {
    await DownloadModelActivity({ ...args, hfToken: 'hf_gated' }, { access });
    expect(applied.map((manifest) => manifest.kind)).toEqual(['Namespace', 'Secret', 'Job']);
    expect(JSON.stringify(applied[2])).not.toContain('hf_gated');
    expect(said.some((call) => call.includes('delete') && call.includes('secret'))).toBe(true);
  });

  it('says the model was already on the machine when the job found it there', async () => {
    access.kubectl.mockImplementation(async (_target, argv) => (argv.includes('logs') ? 'already on this machine' : argv.includes('jsonpath={.status.succeeded}|{.status.failed}') ? '1|' : ''));
    expect(await DownloadModelActivity(args, { access })).toMatchObject({ skipped: true });
  });

  const failedSaying = (logs: string) => access.kubectl.mockImplementation(async (_target, argv) => (argv.includes('logs') ? logs : argv.includes('jsonpath={.status.succeeded}|{.status.failed}') ? '|1' : ''));
  const failure = async (): Promise<ApplicationFailure> => DownloadModelActivity(args, { access }).then(() => { throw new Error('the download succeeded'); }, (err: unknown) => err as ApplicationFailure);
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

  it('says the machine\'s disk is read-only, with the path, for good', async () => {
    failedSaying('koala-reach-failed {"url": "https://huggingface.co/acme/tiny/resolve/main/config.json", "disk": "/cache/acme-tiny", "said": "[Errno 30] Read-only file system", "code": "EROFS"}');
    const readOnly = await failure();
    expect(readOnly.nonRetryable).toBe(true);
    expect(readOnly.message).toBe('acme/tiny could not be written on the machine: its disk is read-only at /cache/acme-tiny');
  });
});
