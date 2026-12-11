import { describe, expect, it } from 'vitest';
import { addressGiven, heardNotice, NOTHING_HEARD, noticeSplitter, onlineWith, tailscaleAnswers, TAILSCALED_FAILED, type TailscaleState } from './tailscale-state.js';

const printed = (notice: object): string => `${JSON.stringify(notice, null, '\t')}\n`;

const split = (...chunks: string[]): string[] => {
  const notices: string[] = [];
  const splitter = noticeSplitter((text) => notices.push(text));
  for (const chunk of chunks) splitter.push(chunk);
  return notices.map((text) => JSON.stringify(JSON.parse(text)));
};

const heard = (backend: string, addresses: string[] = [], online = false): TailscaleState => ({ answering: true, backend, addresses, online });
const silent: TailscaleState = { answering: false, why: 'failed to connect to local tailscaled' };

describe('reading what Tailscale\'s notification bus says', () => {
  it('gives each notice once as the bus prints them, whole across any pieces they arrive in', () => {
    const first = printed({ State: 2, Prefs: { ControlURL: 'https://mesh.test', Hostinfo: { Services: [{ Proto: 'tcp' }] } } });
    const second = printed({ SelfChange: { Addresses: ['100.64.0.7/32'] } });
    const both = first + second;
    expect(split(both.slice(0, 17), both.slice(17, 60), both.slice(60))).toEqual([JSON.stringify(JSON.parse(first)), JSON.stringify(JSON.parse(second))]);
  });

  it('follows the state, the addresses and being online through the first notice\'s status and each change after it', () => {
    const initial = heardNotice(NOTHING_HEARD, { State: 5, InitialStatus: { BackendState: 'Starting', Self: { TailscaleIPs: null } } });
    expect(initial).toEqual(heard('Starting'));
    const given = heardNotice(initial, { SelfChange: { Addresses: ['100.64.0.7/32', 'fd7a:115c:a1e0::7/128'], Online: true } });
    expect(given).toEqual(heard('Starting', ['100.64.0.7', 'fd7a:115c:a1e0::7'], true));
    const running = heardNotice(given, { State: 6 });
    expect(running).toEqual(heard('Running', ['100.64.0.7', 'fd7a:115c:a1e0::7'], true));
    expect(heardNotice(running, { SelfChange: { Addresses: ['100.64.0.7/32'] } })).toEqual(heard('Running', ['100.64.0.7'], true));
    expect(heardNotice(NOTHING_HEARD, { State: 2, InitialStatus: { BackendState: 'NeedsLogin', Self: { TailscaleIPs: ['100.64.0.9'], Online: false } } })).toEqual(heard('NeedsLogin', ['100.64.0.9']));
    expect(heardNotice(running, { State: 42 })).toEqual(heard('state 42', ['100.64.0.7', 'fd7a:115c:a1e0::7'], true));
  });
});

describe('judging Tailscale while the machine joins and comes back', () => {
  it('has Tailscale answering at its first notice, waits while it does not, and gives up once systemd says tailscaled failed', () => {
    expect(tailscaleAnswers(heard('NoState'), false)).toEqual({ done: true });
    expect(tailscaleAnswers(silent, false)).toEqual({ waiting: 'failed to connect to local tailscaled' });
    expect(tailscaleAnswers(silent, true)).toEqual({ hopeless: TAILSCALED_FAILED });
  });

  it('has the machine online with the mesh, waits while it is starting, and gives up when Tailscale needs a login or stopped', () => {
    const online = onlineWith('https://mesh.test');
    expect(online(heard('Running', ['100.64.0.7'], true), false)).toEqual({ done: true });
    expect(online(heard('Starting'), false)).toEqual({ waiting: 'Tailscale is Starting, not yet online with https://mesh.test' });
    expect(online(heard('NeedsLogin'), false)).toEqual({ hopeless: 'Tailscale is NeedsLogin after joining https://mesh.test, so the key was not taken' });
    expect(online(heard('Stopped'), false)).toEqual({ hopeless: 'Tailscale is Stopped after joining https://mesh.test, so the key was not taken' });
    expect(online(silent, false)).toEqual({ waiting: 'failed to connect to local tailscaled' });
    expect(online(silent, true)).toEqual({ hopeless: TAILSCALED_FAILED });
  });

  it('has an address once Tailscale gives the machine one, and gives up when it will not join by itself', () => {
    expect(addressGiven(heard('Running', ['fd7a:115c:a1e0::7', '100.64.0.7'], true), false)).toEqual({ done: '100.64.0.7' });
    expect(addressGiven(heard('Starting', ['fd7a:115c:a1e0::7']), false)).toEqual({ waiting: 'Tailscale has given this machine no address yet' });
    for (const backend of ['NeedsLogin', 'NeedsMachineAuth', 'Stopped']) {
      expect(addressGiven(heard(backend, ['100.64.0.7']), false)).toEqual({ hopeless: `Tailscale is ${backend}, so it will not join by itself; run the command from My Machines again` });
    }
    expect(addressGiven(silent, false)).toEqual({ waiting: 'failed to connect to local tailscaled' });
    expect(addressGiven(silent, true)).toEqual({ hopeless: TAILSCALED_FAILED });
  });
});
