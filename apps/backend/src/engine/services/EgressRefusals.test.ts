import { describe, expect, it, vi } from 'vitest';
import type { Followed, ProcessResult } from '../../platform/index.js';
import { REFUSED_OFTEN, sandboxNotes, type Refusals } from '../lib/egress-refusals.js';
import { EgressRefusals, followingRefusals } from './EgressRefusals.js';

const line = (at: number, from = '10.42.0.7'): string =>
  `2026-12-29T10:00:00.${String(at).padStart(9, '0')}Z ${JSON.stringify({ time: 't', from, as: '-', method: 'CONNECT', host: 'evil.example', port: '443', verdict: 'TCP_DENIED', status: 403 })}\n`;

const lines = (from: number, count: number, address?: string): string => Array.from({ length: count }, (_, at) => line(from + at, address)).join('');

const POD = JSON.stringify({ items: [{ metadata: { uid: 'pod-1', creationTimestamp: '2026-12-29T09:00:00Z', annotations: sandboxNotes({ runId: 'run-1', ownerId: 'ann', agent: 'executor' }) } }] });

function proxy(answers: () => Promise<string> = async () => POD, recording: () => Promise<void> = async () => undefined) {
  const opened: { args: readonly string[]; say: (chunk: string) => void; end: (result: ProcessResult) => void }[] = [];
  const noted: Refusals[] = [];
  const logged: string[] = [];
  let openedOne: () => void = () => undefined;
  const kube = {
    own: () => ({ clusterId: 'here', kind: 'koala' as const }),
    kubectl: vi.fn(async () => answers()),
    follow: vi.fn(async (_target: unknown, args: readonly string[], say: (chunk: string) => void): Promise<Followed> => {
      let end: (result: ProcessResult) => void = () => undefined;
      const ended = new Promise<ProcessResult>((done) => { end = done; });
      opened.push({ args, say, end });
      openedOne();
      return { pid: undefined, stop: () => end({ code: 143, stdout: '', stderr: '' }), exited: ended, ended };
    }),
  };
  const again = { seconds: 0, take: () => 0, atLeast: () => undefined, later: vi.fn(), after: async () => undefined, reset: vi.fn() };
  const service = new EgressRefusals({ kube, poisoning: { refused: async (refusals) => { await recording(); noted.push(refusals); } }, again: () => again, log: (message) => logged.push(message) });
  const untilOpened = async (count: number): Promise<void> => {
    while (opened.length < count) await new Promise<void>((done) => { openedOne = done; });
  };
  return { opened, noted, logged, kube, service, untilOpened };
}

describe('following what the egress proxy refuses', () => {
  it('notes a sandbox refused often, once, asking whose address it is and not once per line', async () => {
    const { opened, noted, kube, service, untilOpened } = proxy();
    void service.follow();
    await untilOpened(1);
    expect(opened[0]!.args).toEqual(['logs', '-n', 'koala-egress', 'deployment/egress-proxy', '-c', 'squid', '--timestamps', '-f']);
    const said = lines(1, REFUSED_OFTEN * 3);
    opened[0]!.say(said.slice(0, 700));
    opened[0]!.say(said.slice(700));
    await service.settled();
    expect(noted).toEqual([{ sandbox: expect.objectContaining({ runId: 'run-1', ownerId: 'ann' }) as unknown, times: REFUSED_OFTEN, to: [{ to: 'evil.example:443', times: REFUSED_OFTEN }] }]);
    expect(kube.kubectl.mock.calls.length).toBeLessThan(4);
    expect(kube.kubectl).toHaveBeenCalledWith(expect.anything(), ['get', 'pods', '-A', '-l', 'app=koala-workspace', '--field-selector', 'status.podIP=10.42.0.7', '-o', 'json']);
    service.stop();
  });

  it('goes on where it was when the log ends, counting no line twice', async () => {
    const { opened, noted, logged, service, untilOpened } = proxy();
    void service.follow();
    await untilOpened(1);
    opened[0]!.say(lines(1, REFUSED_OFTEN - 1));
    await service.settled();
    opened[0]!.end({ code: 1, stdout: '', stderr: 'the proxy restarted' });
    await untilOpened(2);
    expect(opened[1]!.args).toEqual([...opened[0]!.args, '--since-time=2026-12-29T10:00:00Z']);
    expect(logged.join('\n')).toMatch(/the proxy restarted/);
    opened[1]!.say(lines(1, REFUSED_OFTEN - 1));
    await service.settled();
    expect(noted).toEqual([]);
    opened[1]!.say(line(REFUSED_OFTEN));
    await service.settled();
    expect(noted).toHaveLength(1);
    service.stop();
  });

  it('says when it cannot tell whose address was refused, and goes on', async () => {
    let answer = async (): Promise<string> => { throw new Error('the API server is away'); };
    const { opened, noted, logged, service, untilOpened } = proxy(() => answer());
    void service.follow();
    await untilOpened(1);
    opened[0]!.say(line(1));
    await service.settled();
    expect(logged.join('\n')).toMatch(/10\.42\.0\.7 was refused evil\.example:443, and whose sandbox it is could not be read: the API server is away/);
    answer = async () => '{"items":[]}';
    opened[0]!.say(line(2));
    await service.settled();
    expect(logged.join('\n')).toMatch(/10\.42\.0\.7 was refused evil\.example:443, and no sandbox has that address/);
    answer = async () => POD;
    opened[0]!.say(lines(3, REFUSED_OFTEN));
    await service.settled();
    expect(noted).toHaveLength(1);
    service.stop();
  });

  it('says which run was refused when that cannot be recorded, and still notes the next run', async () => {
    const other = POD.replace('pod-1', 'pod-2').replaceAll('run-1', 'run-2');
    let pod = POD;
    let away = true;
    const { opened, noted, logged, service, untilOpened } = proxy(async () => pod, async () => { if (away) throw new Error('the database is away'); });
    void service.follow();
    await untilOpened(1);
    opened[0]!.say(lines(1, REFUSED_OFTEN));
    await service.settled();
    expect(logged).toEqual([`[egress] run run-1 was refused ${REFUSED_OFTEN} times, and that could not be recorded: the database is away`]);
    [pod, away] = [other, false];
    opened[0]!.say(lines(REFUSED_OFTEN + 1, REFUSED_OFTEN));
    await service.settled();
    expect(noted.map((one) => one.sandbox.runId)).toEqual(['run-2']);
    service.stop();
  });

  it('begins only when it is called for, once the proxy is up', async () => {
    const { opened, noted, kube, untilOpened } = proxy();
    const poisoning = { refused: async (refusals: Refusals) => { noted.push(refusals); } };
    const begin = followingRefusals({ kube, poisoning });
    expect(kube.follow).not.toHaveBeenCalled();
    const service = begin();
    await untilOpened(1);
    opened[0]!.say(lines(1, REFUSED_OFTEN));
    await service.settled();
    expect(noted.map((one) => one.sandbox.runId)).toEqual(['run-1']);
    service.stop();
  });

  it('follows nothing more once stopped', async () => {
    const { opened, service, untilOpened } = proxy();
    const following = service.follow();
    await untilOpened(1);
    service.stop();
    await following;
    expect(opened).toHaveLength(1);
  });
});
