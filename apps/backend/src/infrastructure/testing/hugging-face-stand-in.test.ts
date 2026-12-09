import { describe, expect, it } from 'vitest';
import type { Listener, Source } from '@koala/engine-core/until';
import { reopening } from '@koala/engine-core/reopening';
import type { Listed } from '@koala/provision';
import { answeredByName, type Checked } from './hugging-face-stand-in.js';
import type { Ending } from './rolled-out.js';

const service = { kind: 'Service', metadata: { name: 'hf' } };
const pod = (phase = 'Running') => ({ kind: 'Pod', metadata: { name: 'hf' }, status: { phase } });

const cluster = (first: Listed) => {
  let listener: Listener<Listed> | undefined;
  const source: Source<Listed> = (heard) => {
    listener = heard;
    queueMicrotask(() => heard.change(first));
    return { close: () => { listener = undefined; } };
  };
  return { source, now: (listed: Listed) => listener?.change(listed), open: () => listener !== undefined };
};

const never: Ending = () => ({ close: () => undefined });

const asking = (answers: Checked[], between?: (at: number) => void) => {
  let at = 0;
  return async (): Promise<Checked> => {
    between?.(at);
    const answer = answers[Math.min(at, answers.length - 1)]!;
    at += 1;
    return answer;
  };
};

const checked = (watching: Source<Listed>, ask: () => Promise<Checked>, ending: Ending = never) =>
  answeredByName({ what: 'the stand-in in shop to answer by its name', ask, watching, service: 'hf', pod: 'hf', ending, wait: reopening(0) });

describe('the Hugging Face stand-in, answering by its name once its service sends to its ready pod', () => {
  it('asks again, never failing, while its name does not resolve yet though its Service is there, or its address is not routed yet, and ends once it answers', async () => {
    const { source, open } = cluster({ items: [service, pod()] });
    const said: Checked[] = [{ code: 'ENOTFOUND', said: 'Name or service not known' }, { code: 'ETIMEDOUT', said: 'timed out connecting' }, { code: 'ECONNREFUSED', said: 'refused' }, { status: 200 }];
    await checked(source, asking(said));
    expect(open()).toBe(false);
  });

  it('fails at once, naming it, when its name does not resolve and its Service is gone, which no wait brings back', async () => {
    const { source } = cluster({ items: [pod()] });
    await expect(checked(source, asking([{ code: 'ENOTFOUND', said: 'Name or service not known' }]))).rejects.toThrow('the stand-in in shop to answer by its name: service/hf is gone');
  });

  it('fails at once, naming the pod, when its pod ends while it is asked again', async () => {
    const { source, now } = cluster({ items: [service, pod()] });
    const ask = asking([{ code: 'ECONNREFUSED', said: 'refused' }], (at) => { if (at === 1) now({ items: [service, pod('Failed')] }); });
    await expect(checked(source, ask)).rejects.toThrow('the stand-in in shop to answer by its name: pod/hf has ended Failed');
  });

  it('fails at once with what it answered when it answers with a refusal', async () => {
    const { source } = cluster({ items: [service, pod()] });
    await expect(checked(source, asking([{ status: 404 }]))).rejects.toThrow('the stand-in in shop to answer by its name: it answered 404');
  });

  it('fails with why once the cluster it runs on has ended', async () => {
    const { source } = cluster({ items: [service, pod()] });
    const ended: Ending = (listener) => { queueMicrotask(() => listener.broke('its control plane is gone')); return { close: () => undefined }; };
    await expect(checked(source, asking([{ code: 'ECONNREFUSED', said: 'refused' }]), ended)).rejects.toThrow('its control plane is gone');
  });
});
