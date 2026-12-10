import { describe, expect, it } from 'vitest';
import { failureOf } from '@koala/engine-core/failures';
import { pushOpenWebUiWebSearchConfig } from './openwebui-admin.js';

const CONFIG = 'http://localhost:8080/api/v1/retrieval/config';

const pushed = (answer: string) => {
  const ran: string[][] = [];
  const kubectl = async (args: string[]) => { ran.push(args); return answer; };
  return { ran, push: () => pushOpenWebUiWebSearchConfig(kubectl, 'webui-1a2b', { enableWebSearch: true }) };
};

describe('pushing web search settings into a running Open WebUI', () => {
  it('asks Open WebUI with a limit on connecting and none on its answer', async () => {
    const { ran, push } = pushed('OK: pushed web search config via Open WebUI admin API');
    await push();
    const script = ran[0]!.at(-1)!;
    expect(script).toContain('opener.open(');
    expect(script).not.toMatch(/urlopen|timeout=/);
  });

  it('fails so it is asked again when Open WebUI refused the connection, saying why', async () => {
    const { push } = pushed(`koala-reach-failed {"url": "${CONFIG}", "said": "[Errno 111] Connection refused", "code": "ECONNREFUSED"}`);
    const failed = await push().then(() => undefined, (err: unknown) => err);
    expect((failed as Error).message).toBe(`Open WebUI's web search settings could not be pushed to ${CONFIG}: [Errno 111] Connection refused`);
    expect(failureOf(failed)).toEqual({ kind: 'temporary', reason: 'it refused the connection (ECONNREFUSED)' });
  });

  it('fails for good when Open WebUI refused the request', async () => {
    const { push } = pushed(`koala-reach-failed {"url": "${CONFIG}", "status": 401, "said": "401 Unauthorized"}`);
    expect(failureOf(await push().then(() => undefined, (err: unknown) => err))).toEqual({ kind: 'final', reason: 'it refused the request (401)' });
  });
});
